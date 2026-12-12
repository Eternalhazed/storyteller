import { useCallback, useMemo } from "react"

import { seriesCardLabel, seriesCoverLabel } from "@/components/seriesLabel"
import { type BookWithRelations } from "@/database/books"
import { type UUID } from "@/uuid"
import { type HomeCatalogItem, type HomeSeriesGap } from "@/store/homeSections"
import { type SeriesSuggestionState } from "@/store/readingPersonalization"
import { seriesPosition } from "@/store/seriesProgress"

import { useSeriesProgress } from "./useSeriesProgress"

/** The series-driven inputs for Home: next books, series to start, labels. */
export function useHomeSeriesInputs(
  books: readonly BookWithRelations[],
  getSeriesState: (
    seriesUuid: string,
    serverUuid: UUID | null,
  ) => SeriesSuggestionState | undefined,
) {
  const progress = useSeriesProgress(books)

  const seriesNext = useMemo(
    () =>
      progress
        .map((series) => ({
          series,
          preference: getSeriesState(
            series.uuid,
            series.books[0]?.serverUuid ?? null,
          ),
        }))
        .filter(
          ({ series, preference }) =>
            preference !== "paused" &&
            preference !== "hidden" &&
            (preference === "following" || series.state !== "notStarted"),
        )
        .sort(
          (a, b) =>
            Number(b.preference === "following") -
              Number(a.preference === "following") ||
            b.series.lastActivity - a.series.lastActivity,
        )
        .flatMap(
          ({
            series,
          }): (
            | { bookUuid: UUID; reason: string; seriesUuid: string }
            | HomeCatalogItem
            | HomeSeriesGap
          )[] => {
            if (series.catalog) {
              const { next, announced, summary, releasedCount } = series.catalog
              if (next?.book) {
                return [
                  {
                    bookUuid: next.book.uuid,
                    seriesUuid: series.uuid,
                    reason: `Next in ${series.name} · #${next.entry.position}`,
                  },
                ]
              }
              const row = next ?? announced
              const serverUuid = series.books[0]?.serverUuid
              return row && serverUuid
                ? [
                    {
                      catalog: row.entry,
                      seriesUuid: summary.uuid,
                      serverUuid,
                      released: row.released,
                      releasedCount,
                    },
                  ]
                : []
            }
            return series.next
              ? [
                  {
                    bookUuid: series.next.uuid,
                    seriesUuid: series.uuid,
                    reason:
                      series.furthestRead === null
                        ? `Next in ${series.name} · ${seriesCardLabel(series)}`
                        : `You finished ${series.name} #${series.furthestRead} · ${seriesCardLabel(series)}`,
                  },
                ]
              : series.nextMissing !== null
                ? [
                    {
                      seriesUuid: series.uuid,
                      serverUuid: series.books[0]?.serverUuid ?? null,
                      seriesName: series.name,
                      missingPosition: series.nextMissing,
                      known: series.missing.includes(series.nextMissing),
                    },
                  ]
                : []
          },
        ),
    [progress, getSeriesState],
  )

  const seriesStarts = useMemo(
    () =>
      progress
        .filter(
          (series) =>
            series.state === "notStarted" &&
            getSeriesState(series.uuid, series.books[0]?.serverUuid ?? null) ===
              undefined,
        )
        .flatMap((series) => {
          const first = series.catalog
            ? series.catalog.mainRows.find(({ book }) => !!book)?.book
            : series.books[0]
          return first ? [{ series, first }] : []
        })
        // The newest additions are usually the ones picked to start next.
        .sort(
          (a, b) =>
            new Date(b.first.createdAt).valueOf() -
            new Date(a.first.createdAt).valueOf(),
        )
        .map(({ series, first }) => {
          const number = seriesPosition(
            first,
            series.uuid,
            series.catalog?.summary,
          )
          return {
            bookUuid: first.uuid as UUID,
            reason:
              number === null || number <= 1
                ? `First book of ${series.name}`
                : `First you own: ${series.name} #${number}`,
          }
        }),
    [progress, getSeriesState],
  )

  const coverLabel = useCallback(
    (book: BookWithRelations) => seriesCoverLabel(book, progress),
    [progress],
  )

  return { progress, seriesNext, seriesStarts, coverLabel }
}
