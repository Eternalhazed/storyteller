import { seriesCoverLabel } from "@/components/seriesLabel"
import { type BookWithRelations } from "@/database/books"
import { useSeriesProgress } from "./useSeriesProgress"

/** The byline for a book in a series, otherwise null. */
export function useSeriesCoverLabel(book: BookWithRelations, enabled = true) {
  const progress = useSeriesProgress(
    undefined,
    enabled && book.series.length > 0,
  )
  return enabled ? seriesCoverLabel(book, progress) : null
}
