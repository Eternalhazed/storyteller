import { skipToken } from "@reduxjs/toolkit/query"

import type { BookWithRelations } from "@/database/books"
import type { AccountSeriesSummaries } from "@/database/series"
import { useListBooksQuery } from "@/store/localApi"
import { localSeriesApi } from "@/store/localSeriesApi"
import { withoutPeriodicals } from "@/store/periodicals"
import {
  type SeriesProgress,
  type SeriesSummariesByServer,
  getSeriesProgress,
} from "@/store/seriesProgress"

const EMPTY_BOOKS: BookWithRelations[] = []

const catalogsBySnapshot = new WeakMap<
  AccountSeriesSummaries[],
  SeriesSummariesByServer
>()
const progressByBooks = new WeakMap<
  readonly BookWithRelations[],
  {
    snapshot: AccountSeriesSummaries[] | undefined
    day: number
    progress: SeriesProgress[]
  }
>()

function summaryLookup(snapshot: AccountSeriesSummaries[]) {
  let lookup = catalogsBySnapshot.get(snapshot)
  if (!lookup) {
    lookup = new Map(
      snapshot.map(({ serverUuid, seriesSummaries }) => [
        serverUuid,
        new Map(seriesSummaries?.map((summary) => [summary.uuid, summary])),
      ]),
    )
    catalogsBySnapshot.set(snapshot, lookup)
  }
  return lookup
}

/** Share one calculation across every thumbnail and other consumer of this library. */
export function useSeriesProgress(
  suppliedBooks?: readonly BookWithRelations[],
  enabled = true,
) {
  const { data: books = EMPTY_BOOKS } = useListBooksQuery(
    !enabled || suppliedBooks !== undefined ? skipToken : undefined,
  )
  const { data: snapshot } = localSeriesApi.useListLocalSeriesSummariesQuery(
    enabled ? undefined : skipToken,
  )
  if (!enabled) return EMPTY_PROGRESS
  return cachedSeriesProgress(suppliedBooks ?? books, snapshot)
}

export function cachedSeriesProgress(
  list: readonly BookWithRelations[] = EMPTY_BOOKS,
  snapshot?: AccountSeriesSummaries[],
) {
  const day = Math.floor(Date.now() / 86_400_000)
  const cached = progressByBooks.get(list)
  if (cached?.day === day && cached.snapshot === snapshot)
    return cached.progress
  const progress = getSeriesProgress(
    withoutPeriodicals(list),
    snapshot && summaryLookup(snapshot),
    new Date(day * 86_400_000).toISOString().slice(0, 10),
  )
  progressByBooks.set(list, { snapshot, day, progress })
  return progress
}

const EMPTY_PROGRESS: SeriesProgress[] = []
