import { skipToken } from "@reduxjs/toolkit/query"

import { seriesCoverLabel } from "@/components/seriesLabel"
import { type BookWithRelations } from "@/database/books"
import { useListBooksQuery } from "@/store/localApi"
import { localSeriesApi } from "@/store/localSeriesApi"

import { cachedSeriesProgress } from "./useSeriesProgress"

/** The byline for a book in a series, otherwise null. */
export function useSeriesCoverLabel(book: BookWithRelations, enabled = true) {
  const arg = enabled && book.series.length > 0 ? undefined : skipToken
  const { data: snapshot } =
    localSeriesApi.useListLocalSeriesSummariesQuery(arg)
  const { label } = useListBooksQuery(arg, {
    selectFromResult: ({ data }) => ({
      label:
        arg === skipToken
          ? null
          : seriesCoverLabel(book, cachedSeriesProgress(data, snapshot)),
    }),
  })
  return label
}
