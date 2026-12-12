import {
  type SeriesSummary,
  type SeriesSummaryBook,
} from "@storyteller/web/src/catalog/seriesSummaryTypes"

import type { BookWithRelations } from "@/database/books"
import type { UUID } from "@/uuid"

export type SeriesMembership = {
  uuid: string
  name?: string
  position: number | null
  featured?: "true" | "false" | boolean
}

export type SeriesProgressBook = {
  uuid?: string
  serverUuid?: string | null
  status: { name: string } | null
  series: readonly SeriesMembership[]
  position?: {
    timestamp: number
    locator: { locations?: { totalProgression?: number } }
  } | null
}

export type SeriesState = "notStarted" | "inProgress" | "caughtUp"

type ReadingRank = 0 | 1 | 2

export type CatalogSeriesRow<Book> = {
  entry: SeriesSummaryBook
  book: Book | undefined
  released: boolean
  rank: ReadingRank | undefined
  prequel: boolean
}

type CatalogProgress<Book> = {
  summary: SeriesSummary
  rows: CatalogSeriesRow<Book>[]
  mainRows: CatalogSeriesRow<Book>[]
  next: CatalogSeriesRow<Book> | undefined
  announced: CatalogSeriesRow<Book> | undefined
  furthestReading: number | null
  releasedCount: number
  releasedOwned: number
  releasedRead: number
  remaining: number
}

export type SeriesSummariesByServer = ReadonlyMap<
  string,
  ReadonlyMap<string, SeriesSummary>
>

export type SeriesProgress<
  Book extends SeriesProgressBook = BookWithRelations,
> = {
  uuid: string
  name: string
  books: Book[]
  furthestRead: number | null
  ahead: Book[]
  behind: Book[]
  next: Book | null
  missing: number[]
  nextMissing: number | null
  state: SeriesState
  lastActivity: number
  owned: number
  catalog?: CatalogProgress<Book>
}

export function getFeaturedSeries<Book extends SeriesProgressBook>(book: Book) {
  return (
    book.series.find(
      (series) => series.featured === "true" || series.featured === true,
    ) ??
    book.series[0] ??
    null
  )
}

export function seriesPosition(
  book: SeriesProgressBook,
  seriesUuid: string,
  summary?: SeriesSummary,
) {
  return (
    (summary?.status === "found" && book.uuid
      ? summary.copies[book.uuid as UUID]
      : undefined) ??
    book.series.find(({ uuid }) => uuid === seriesUuid)?.position ??
    null
  )
}

function readingRank(book: SeriesProgressBook): ReadingRank {
  if (book.status?.name === "Read") return 2
  return book.status?.name === "Reading" ||
    (book.position?.locator.locations?.totalProgression ?? 0) > 0
    ? 1
    : 0
}

/** Book details look forward from the displayed book, not from the reader's series progress. */
export function nextCatalogBookAfter<Book>(
  rows: readonly CatalogSeriesRow<Book>[],
  position: number | null,
) {
  if (position === null) return undefined
  return rows.find((row) => row.entry.position > position && row.rank !== 2)
}

/**
 * After finishing a book, offer the one right after it, even when a later book
 * is already started; unlike book details, only a book that is out or owned.
 */
export function nextCatalogBookAfterFinish<Book>(
  rows: readonly CatalogSeriesRow<Book>[],
  position: number | null,
) {
  if (position === null) return undefined
  return rows.find(
    (row) =>
      row.entry.position > position &&
      row.rank !== 2 &&
      (row.released || row.book !== undefined),
  )
}

function catalogProgress<Book extends SeriesProgressBook>(
  entries: readonly { book: Book; position: number | null }[],
  summary: SeriesSummary,
  today: string | undefined,
) {
  const byPosition = new Map<
    number,
    { book: Book; rank: ReadingRank; explicit: boolean }
  >()
  for (const { book, position } of entries) {
    if (position === null) continue
    const explicit =
      !!book.uuid && summary.copies[book.uuid as UUID] !== undefined
    const rank = readingRank(book)
    const copy = byPosition.get(position)
    if (
      !copy ||
      (explicit && !copy.explicit) ||
      (explicit === copy.explicit && rank > copy.rank)
    ) {
      byPosition.set(position, { book, rank, explicit })
    }
  }

  let furthestRead: number | null = null
  let furthestReading: number | null = null
  let after = -1
  let releasedCount = 0
  let releasedOwned = 0
  let releasedRead = 0
  let announced: CatalogSeriesRow<Book> | undefined
  const hasMainSequence = summary.books.some(({ position }) => position >= 1)
  const rows = summary.books.map((entry) => {
    const copy = byPosition.get(entry.position)
    const released =
      entry.released ||
      (today !== undefined &&
        entry.releaseDate !== null &&
        entry.releaseDate <= today)
    return {
      entry,
      book: copy?.book,
      released,
      rank: copy?.rank,
      prequel: hasMainSequence && entry.position < 1,
    }
  })
  const mainRows = rows.some(({ prequel }) => prequel)
    ? rows.filter(({ prequel }) => !prequel)
    : rows
  for (const [index, row] of mainRows.entries()) {
    const { entry, released, rank } = row
    if (rank === 2) furthestRead = entry.position
    if (rank === 1) furthestReading = entry.position
    if (rank) after = index
    if (released) {
      releasedCount++
      if (rank !== undefined) releasedOwned++
      if (rank === 2) releasedRead++
    } else if (
      rank === undefined &&
      entry.releaseDate &&
      (!announced || entry.releaseDate < announced.entry.releaseDate!)
    ) {
      announced = row
    }
  }

  let next: CatalogSeriesRow<Book> | undefined
  let remaining = 0
  for (let index = after + 1; index < mainRows.length; index++) {
    const row = mainRows[index]!
    if (row.released || row.book) {
      next ??= row
      remaining++
    }
  }
  const behind: Book[] = []
  const ahead: Book[] = []
  for (const [index, { book, rank }] of mainRows.entries()) {
    if (!book || rank === 2) continue
    if (index < after) behind.push(book)
    else if (index > after) ahead.push(book)
  }
  return {
    furthestRead,
    ahead,
    behind,
    catalog: {
      summary,
      rows,
      mainRows,
      next,
      announced,
      furthestReading,
      releasedCount,
      releasedOwned,
      releasedRead,
      remaining,
    },
  }
}

/** Finished means Read, even when the reader has skipped earlier volumes. */
export function getSeriesProgress<Book extends SeriesProgressBook>(
  books: readonly Book[],
  summaries?: SeriesSummariesByServer,
  today?: string,
): SeriesProgress<Book>[] {
  const grouped = new Map<
    string,
    {
      uuid: string
      name: string
      entries: { book: Book; position: number | null }[]
      summary: SeriesSummary | undefined
    }
  >()
  for (const book of books) {
    const server = book.serverUuid ? summaries?.get(book.serverUuid) : undefined
    for (const series of book.series) {
      const key = `${book.serverUuid ?? ""}:${series.uuid}`
      let group = grouped.get(key)
      if (!group) {
        const summary = server?.get(series.uuid)
        group = {
          uuid: series.uuid,
          name: series.name ?? "",
          entries: [],
          summary: summary?.status === "found" ? summary : undefined,
        }
        grouped.set(key, group)
      }
      group.entries.push({
        book,
        position: group.summary
          ? seriesPosition(book, series.uuid, group.summary)
          : series.position,
      })
    }
  }

  return Array.from(grouped.values(), ({ uuid, name, entries, summary }) => {
    entries.sort((a, b) => {
      if (a.position === null) return b.position === null ? 0 : 1
      if (b.position === null) return -1
      return a.position - b.position
    })

    if (summary) {
      const { catalog, furthestRead, ahead, behind } = catalogProgress(
        entries,
        summary,
        today,
      )
      let lastActivity = 0
      for (const { book } of entries)
        lastActivity = Math.max(lastActivity, book.position?.timestamp ?? 0)
      return {
        uuid,
        name,
        books: entries.map(({ book }) => book),
        catalog,
        furthestRead,
        ahead,
        behind,
        next: catalog.next?.book ?? null,
        missing: catalog.mainRows.flatMap(({ entry, book, released }) =>
          released && !book ? [entry.position] : [],
        ),
        nextMissing:
          catalog.next && !catalog.next.book
            ? catalog.next.entry.position
            : null,
        state:
          furthestRead === null && catalog.furthestReading === null
            ? "notStarted"
            : catalog.next
              ? "inProgress"
              : "caughtUp",
        lastActivity,
        owned: entries.length,
      }
    }

    let furthestRead: number | null = null
    let furthestStarted: number | null = null
    let started = false
    let lastActivity = 0
    let highestInteger = 0
    const ownedPositions = new Set<number>()
    for (const { book, position } of entries) {
      const rank = readingRank(book)
      if (rank > 0) started = true
      lastActivity = Math.max(lastActivity, book.position?.timestamp ?? 0)
      if (position === null) continue
      ownedPositions.add(position)
      if (Number.isInteger(position))
        highestInteger = Math.max(highestInteger, position)
      if (rank === 2 && (furthestRead === null || position > furthestRead)) {
        furthestRead = position
      }
      if (rank && (furthestStarted === null || position > furthestStarted)) {
        furthestStarted = position
      }
    }

    const ahead: Book[] = []
    const behind: Book[] = []
    for (const { book, position } of entries) {
      if (position === null || book.status?.name === "Read") continue
      if (furthestRead === null || position > furthestRead) ahead.push(book)
      if (furthestStarted !== null && position < furthestStarted)
        behind.push(book)
    }

    const missing: number[] = []
    for (let position = 1; position <= highestInteger; position++) {
      if (!ownedPositions.has(position)) missing.push(position)
    }
    const firstAhead = ahead[0]
    const aheadPosition = firstAhead ? seriesPosition(firstAhead, uuid) : null
    // Numbered local volumes are enough to identify a gap. Do not advertise
    // a later copy as Next while an intervening volume is missing.
    // An unnumbered extra can start a series, but can't establish a
    // numbered point from which a volume was skipped.
    const knownGap =
      furthestStarted === null
        ? undefined
        : missing.find(
            (position) =>
              position > (furthestRead ?? 0) &&
              (aheadPosition === null || position < aheadPosition),
          )
    const following = furthestRead === null ? null : furthestRead + 1
    const nextMissing =
      knownGap ??
      (ahead.length === 0 &&
      following !== null &&
      Number.isInteger(following) &&
      !ownedPositions.has(following)
        ? following
        : null)

    return {
      uuid,
      name,
      books: entries.map(({ book }) => book),
      furthestRead,
      ahead,
      behind,
      next: knownGap === undefined ? (firstAhead ?? null) : null,
      missing,
      nextMissing,
      state: !started
        ? "notStarted"
        : ahead.length || knownGap !== undefined
          ? "inProgress"
          : "caughtUp",
      lastActivity,
      owned: entries.length,
    }
  })
}

export function getSeriesProgressByUuid<Book extends SeriesProgressBook>(
  books: readonly Book[],
  seriesUuid: string,
): SeriesProgress<Book> | null {
  return (
    getSeriesProgress(books).find((series) => series.uuid === seriesUuid) ??
    null
  )
}

/** Continue this book's featured series, rather than an unrelated later-read series. */
export function nextInSeriesAfter<
  Book extends SeriesProgressBook & { uuid: string },
>(books: readonly Book[], bookUuid: string): Book | null {
  const book = books.find((candidate) => candidate.uuid === bookUuid)
  if (!book) return null
  const series = getFeaturedSeries(book)
  if (!series || series.position === null) return null
  const currentPosition = series.position
  const progress = getSeriesProgressByUuid(
    books.filter((entry) => entry.serverUuid === book.serverUuid),
    series.uuid,
  )
  const next = progress?.books.find((candidate) => {
    const position = seriesPosition(candidate, series.uuid)
    return (
      position !== null &&
      position > currentPosition &&
      candidate.status?.name !== "Read"
    )
  })
  const nextPosition = next ? seriesPosition(next, series.uuid) : null
  if (
    nextPosition === null ||
    progress?.missing.some(
      (position) => position > currentPosition && position < nextPosition,
    )
  )
    return null
  return next ?? null
}
