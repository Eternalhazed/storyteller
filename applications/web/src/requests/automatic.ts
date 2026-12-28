import { randomUUID } from "node:crypto"

import { normalizeText } from "@/catalog/normalize"
import {
  type SeriesSummary,
  type SeriesSummaryBook,
} from "@/catalog/seriesSummaryTypes"
import {
  type BookRequest,
  countAutomaticSwitches,
  createBookRequest,
  getBookRequest,
  getBookRequestsForUser,
  getDisplacedDownloadHashes,
} from "@/database/bookRequests"
import { getSeries } from "@/database/series"
import { type UUID } from "@/uuid"

import {
  type AcquisitionAdapter,
  type ReleaseRef,
  AdapterError,
} from "./adapter"
import { kindleConverter } from "./convert"
import {
  findWorkInLibrary,
  getEditionNarrators,
  matchesRequestedWork,
} from "./library"
import { UNOPENED_PACK } from "./matching"
import { searchReleases } from "./packs"
import {
  EPUB_AVAILABLE,
  type RankingContext,
  isRecommendable,
  narratorMatches,
  rankReleases,
} from "./ranking"
import {
  type InspectedRelease,
  RequestError,
  getAutoReplaceStalled,
  inspectChosen,
  recordReleaseSwitch,
  requireRequestCollection,
  requestMutationLock,
  toChosenRelease,
} from "./service"
import { type ChosenWork, type Release, type RequestFormat } from "./types"

type ReleasePick =
  | { release: InspectedRelease; error?: never }
  | { release: null; error: string }

async function pickRelease(
  adapter: AcquisitionAdapter,
  format: RequestFormat,
  context: RankingContext,
  accept?: (release: Release) => boolean,
): Promise<ReleasePick> {
  let refusal: string | undefined
  const inspect = async (candidate: ReleaseRef) => {
    try {
      const fresh = await inspectChosen(adapter, candidate, context.work, true)
      return !accept || accept(fresh) ? fresh : null
    } catch (error) {
      if (error instanceof AdapterError && error.permanent) {
        refusal = error.message
        return null
      }
      if (error instanceof RequestError) return null
      throw error
    }
  }
  let candidates: Release[]
  try {
    candidates = await searchReleases(adapter, context.work, format, {
      canConvert: context.canConvert,
    })
  } catch (error) {
    if (!(error instanceof AdapterError && error.permanent)) throw error
    return { release: null, error: error.message }
  }
  const ranked = rankReleases(candidates, format, context)
  // a Kindle file to convert, once no EPUB could be had after all
  const converted = ranked
    .filter((candidate) => candidate.excluded === EPUB_AVAILABLE)
    .map((candidate) => ({ ...candidate, excluded: null }))
  for (const candidate of [...ranked, ...converted]) {
    if (!isRecommendable(candidate) || (accept && !accept(candidate))) continue
    const release = await inspect(candidate)
    if (release) return { release }
  }
  return {
    release: null,
    error:
      refusal ??
      (ranked.some((candidate) => candidate.excluded === UNOPENED_PACK)
        ? "A collection that may hold this book couldn't be opened; pick a version or search again later"
        : "No suitable release is being shared; pick a version"),
  }
}

async function alreadyRequested(
  userId: UUID,
  work: ChosenWork,
): Promise<boolean> {
  const requests = await getBookRequestsForUser(userId, { open: true })
  return requests.some(({ chosenWork }) =>
    matchesRequestedWork(work, chosenWork),
  )
}

/** Request a catalog book using the series summary projected for this reader. */
export async function requestCatalogWork(
  userId: UUID,
  series: Pick<SeriesSummary, "uuid" | "copies">,
  book: SeriesSummaryBook,
  adapter: AcquisitionAdapter,
  { kind = "gap" }: { kind?: "gap" | "successor" } = {},
): Promise<
  { request: BookRequest } | { reason: "owned" | "requested" | "unreleased" }
> {
  const { work, position } = book
  if (!book.released) return { reason: "unreleased" }
  if (
    Object.values(series.copies).includes(position) ||
    (await findWorkInLibrary(work, userId)).length
  ) {
    return { reason: "owned" }
  }
  if (await alreadyRequested(userId, work)) return { reason: "requested" }
  const collectionUuid = await requireRequestCollection(userId)
  const context = {
    work,
    editionNarrators: await getEditionNarrators(userId, series.uuid),
    canConvert: kindleConverter() !== null,
  }
  const [
    { release: ebook, error: ebookError },
    { release: audio, error: audioError },
  ] = await Promise.all([
    pickRelease(adapter, "ebook", context),
    pickRelease(adapter, "audio", context),
  ])

  const lock = await requestMutationLock.lock()
  try {
    // Concurrent batches or automation may have requested this work during search.
    if (await alreadyRequested(userId, work)) return { reason: "requested" }
    const request = await createBookRequest(
      {
        userId,
        collectionUuid,
        kind,
        input: {
          seriesUuid: series.uuid,
          seriesName: work.series.name,
          position,
        },
        chosenWork: work,
        bookUuid: randomUUID(),
        ebookStatus: ebook ? "downloading" : "choosing",
        ebookRelease: ebook && toChosenRelease(ebook),
        ebookInfohash: ebook?.infohash ?? null,
        ebookError: ebookError ?? null,
        audioStatus: audio ? "downloading" : "choosing",
        audioRelease: audio && toChosenRelease(audio),
        audioInfohash: audio?.infohash ?? null,
        audioError: audioError ?? null,
      },
      !ebook || !audio
        ? {
            kind: "requested",
            message: `Requested ${work.title}; choose a version for ${!ebook && !audio ? "the ebook and audiobook" : ebook ? "the audiobook" : "the ebook"}`,
          }
        : { kind: "requested", message: `Requested ${work.title}` },
    )
    return { request }
  } finally {
    lock.unlock()
  }
}

const MAX_AUTOMATIC_SWITCHES = 2

export async function replaceStalledRelease(
  request: BookRequest,
  format: RequestFormat,
  adapter: AcquisitionAdapter,
): Promise<BookRequest | null> {
  const previous = request[`${format}Release`]
  const previousHash = request[`${format}Infohash`]
  const userId = request.userId
  if (!previous || !previousHash || !(await getAutoReplaceStalled(userId)))
    return null
  if (
    (await countAutomaticSwitches(request.uuid, format)) >=
    MAX_AUTOMATIC_SWITCHES
  )
    return null

  const work = request.chosenWork
  let seriesUuid = request.input.seriesUuid
  if (format === "audio" && !seriesUuid && work.series?.name) {
    const name = normalizeText(work.series.name)
    seriesUuid = (await getSeries(userId)).find(
      (series) => normalizeText(series.name) === name,
    )?.uuid
  }
  const editionNarrators =
    format === "audio" ? await getEditionNarrators(userId, seriesUuid) : []
  const requiredNarrators = editionNarrators.filter((name) =>
    narratorMatches(previous, [name]),
  )
  const retired = new Set(
    (await getDisplacedDownloadHashes(request.uuid, format)).map(
      ({ infohash }) => infohash,
    ),
  )
  retired.add(previousHash)
  const { release: replacement } = await pickRelease(
    adapter,
    format,
    { work, editionNarrators, canConvert: kindleConverter() !== null },
    (release) =>
      !(release.id === previous.id && release.source === previous.source) &&
      (!release.infohash || !retired.has(release.infohash)) &&
      (previous.facts.abridged?.value !== false ||
        release.facts.abridged?.value === false) &&
      (!requiredNarrators.length ||
        narratorMatches(release, requiredNarrators)),
  )
  if (!replacement) return null

  const lock = await requestMutationLock.lock()
  try {
    const current = await getBookRequest(request.uuid)
    if (
      !current ||
      current.closedAt ||
      !["downloading", "stalled"].includes(current[`${format}Status`]) ||
      current[`${format}Infohash`] !== previousHash ||
      !(await getAutoReplaceStalled(userId))
    ) {
      return null
    }
    return await recordReleaseSwitch(current, format, replacement, {
      kind: `${format}-auto-switched`,
      message: "Switched to another version: no one was sharing the first",
    })
  } finally {
    lock.unlock()
  }
}
