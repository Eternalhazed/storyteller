import { type SeriesSummaryBook } from "@/catalog/seriesSummaryTypes"
import {
  getEnabledSeriesAutomation,
  getRecentSeriesOptOuts,
  getStartedSeriesBooks,
  markSeriesReleasesChecked,
} from "@/database/seriesAutomation"
import { getReaderSeriesSummaries } from "@/database/seriesCatalogs"
import { logger } from "@/logging"

import { type AcquisitionAdapter, AdapterError } from "./adapter"
import { requestCatalogWork } from "./automatic"
import { matchesRequestedWork } from "./library"
import { sendToReader } from "./push"
import { getRequestCollection } from "./service"

const OPT_OUT_MS = 30 * 24 * 60 * 60_000

/** Use stored reading activity and a release watermark, so a restart loses neither trigger. */
export async function runSeriesAutomation(
  adapter: AcquisitionAdapter,
  now = new Date(),
): Promise<number> {
  const since = new Date(now.valueOf() - OPT_OUT_MS)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ")
  let created = 0
  for (const automation of await getEnabledSeriesAutomation()) {
    const {
      userId,
      seriesUuid,
      keepNextReady,
      getNewReleases,
      releasesCheckedAt,
    } = automation
    try {
      const [series] = await getReaderSeriesSummaries(userId, seriesUuid)
      if (series?.status !== "found" || !(await getRequestCollection(userId)))
        continue
      const candidates: {
        book: SeriesSummaryBook
        reason: "next" | "release"
      }[] = []
      if (keepNextReady) {
        let started = -Infinity
        for (const { bookUuid } of await getStartedSeriesBooks(
          userId,
          seriesUuid,
        )) {
          const position = series.copies[bookUuid]
          if (position !== undefined && position > started) started = position
        }
        if (Number.isFinite(started)) {
          const book = series.books.find((book) => book.position > started)
          if (book?.released) candidates.push({ book, reason: "next" })
        }
      }
      const checkedAt = new Date(series.checkedAt)
      const newReleaseCheck = getNewReleases && checkedAt > releasesCheckedAt
      if (newReleaseCheck) {
        const from = releasesCheckedAt.toISOString().slice(0, 10)
        const through = checkedAt.toISOString().slice(0, 10)
        for (const book of series.books) {
          if (
            book.released &&
            book.releaseDate &&
            book.releaseDate > from &&
            book.releaseDate <= through
          ) {
            if (candidates[0]?.book !== book)
              candidates.push({ book, reason: "release" })
          }
        }
      }

      if (candidates.length) {
        const { dismissed, turnedDown } = await getRecentSeriesOptOuts(
          userId,
          since,
        )
        for (const { book, reason } of candidates) {
          if (
            dismissed.some(
              ({ input, chosenWork }) =>
                (input.seriesUuid === seriesUuid &&
                  input.position === book.position) ||
                matchesRequestedWork(book.work, chosenWork),
            ) ||
            turnedDown.some(
              ({ work }) =>
                work.key === book.work.ids["catalog"] ||
                matchesRequestedWork(book.work, work),
            )
          )
            continue
          const result = await requestCatalogWork(
            userId,
            series,
            book,
            adapter,
            {
              kind: reason === "next" ? "successor" : "gap",
            },
          )
          if (!("request" in result)) continue
          created++
          const { request } = result
          const getting =
            request.ebookStatus === "downloading" ||
            request.audioStatus === "downloading"
          await sendToReader(userId, {
            channel: "requests",
            title: getting
              ? `Getting ${book.work.title}`
              : `${book.work.title} needs your pick`,
            body: !getting
              ? "No suitable version could be picked for you. You can choose one."
              : reason === "next"
                ? "So it's ready when you finish the one before."
                : "It just came out.",
            data: { requestUuid: request.uuid },
          }).catch((err: unknown) => {
            logger.warn(
              { err, requestUuid: result.request.uuid },
              "Failed to notify reader of automatic series request",
            )
          })
        }
      }
      if (newReleaseCheck) {
        await markSeriesReleasesChecked(
          userId,
          seriesUuid,
          releasesCheckedAt,
          checkedAt,
        )
      }
    } catch (err) {
      logger.warn(
        { err, seriesUuid, userId },
        "Failed to run series automation for reader",
      )
      if (err instanceof AdapterError && err.sourceBlocked) break
    }
  }
  return created
}
