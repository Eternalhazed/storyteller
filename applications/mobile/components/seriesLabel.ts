import { type SeriesSummaryBook } from "@storyteller/web/src/catalog/seriesSummaryTypes"

import {
  getFeaturedSeries,
  seriesPosition,
  type SeriesMembership,
  type SeriesProgress,
  type SeriesProgressBook,
} from "@/store/seriesProgress"

export function seriesCardLabel<Book extends SeriesProgressBook>(
  series: SeriesProgress<Book>,
): string {
  if (series.catalog) {
    const { releasedRead, releasedCount, releasedOwned } = series.catalog
    return `Read ${releasedRead} of ${releasedCount} · ${releasedOwned} on your shelf · ${releasedCount - releasedOwned} not in your library`
  }
  if (series.state === "notStarted") return `Not started · ${series.owned}`
  if (series.nextMissing !== null)
    return `#${series.nextMissing} not in library`
  if (series.state === "caughtUp") return "Caught up"
  return series.ahead.length === 1 ? "1 left" : `${series.ahead.length} ahead`
}

export function bookSeriesPositionLabel<Book extends SeriesProgressBook>(
  book: Book,
  membership: SeriesMembership,
  series?: SeriesProgress<Book>,
) {
  const position = seriesPosition(
    book,
    membership.uuid,
    series?.catalog?.summary,
  )
  const bookNumber = position === null ? null : `Book ${position}`
  if (series?.catalog) {
    if (
      series.catalog.rows.some(
        (row) => row.prequel && row.entry.position === position,
      )
    )
      return `#${position} · Prequel`
    return bookNumber
      ? `${bookNumber} of ${series.catalog.releasedCount}`
      : null
  }
  return series
    ? [bookNumber, `${series.owned} on your shelf`].filter(Boolean).join(" · ")
    : bookNumber
}

export function formatSeriesReleaseDate(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    dateStyle: "medium",
    timeZone: "UTC",
  })
}

export function seriesNextLabel(
  entry: SeriesSummaryBook,
  title = entry.work.title,
) {
  return `Next: #${entry.position} ${title}`
}

export function seriesAnnouncementLabel(entry: SeriesSummaryBook | undefined) {
  return entry?.releaseDate
    ? `#${entry.position} out ${formatSeriesReleaseDate(entry.releaseDate)}`
    : null
}

export function seriesCoverLabel<Book extends SeriesProgressBook>(
  book: Book,
  progress: readonly SeriesProgress<Book>[] = [],
): string | null {
  const membership = getFeaturedSeries(book)
  if (!membership) return null
  const current = progress.find(
    (entry) =>
      entry.uuid === membership.uuid &&
      entry.books[0]?.serverUuid === book.serverUuid,
  )
  return current
    ? bookSeriesPositionLabel(book, membership, current)
    : `${membership.name ?? ""}${membership.position === null ? "" : ` #${membership.position}`}`
}
