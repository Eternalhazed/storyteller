import type { BookWithRelations as Book } from "@/database/books"
import type { UUID } from "@/uuid"

import { isInProgress, isPaused, progressOf } from "./homeSections"
import type { BookPersonalization } from "./readingPersonalization"
import { getFeaturedSeries } from "./seriesProgress"

export const sorts = [
  "Recently added",
  "Recently opened",
  "Title",
  "Author",
  "Series order",
  "Progress",
  "Shortest first",
  "Longest first",
  "My rating",
  "Listener rating",
  "Shortlist order",
] as const
export const seriesFilters = [
  "All",
  "In a series",
  "Standalone",
  "Next in series",
] as const
export const formats = ["ebook", "audiobook", "readaloud"] as const
export type LibraryFilter = {
  sort: (typeof sorts)[number]
  status: string
  format: (typeof formats)[number] | "all"
  series: (typeof seriesFilters)[number]
  author: string
  narrator: string
  collection: string
  tag: string
  shelf: string
  query: string
  downloaded: boolean
  shortlisted: boolean
  xray: boolean
  maxHours: number
  myRating: number
  listenerRating: number
}
export const initialFilter: LibraryFilter = {
  sort: "Recently added",
  status: "All",
  format: "all",
  series: "All",
  author: "",
  narrator: "",
  collection: "",
  tag: "",
  shelf: "",
  query: "",
  downloaded: false,
  shortlisted: false,
  xray: false,
  maxHours: 0,
  myRating: 0,
  listenerRating: 0,
}
export type LibraryShelf = { id: string; title: string; filter: LibraryFilter }
export type LibraryIndex = {
  next: ReadonlySet<UUID>
  shortlist: ReadonlyMap<UUID, number>
  personal: ReadonlyMap<UUID, BookPersonalization>
  durations: ReadonlyMap<UUID, number>
  xray: ReadonlySet<UUID>
  shelves: ReadonlyMap<string, ReadonlySet<UUID>>
  now: number
}

/** Apply the same folding on both sides, including apostrophes and diacritics. */
export function searchKey(value: string) {
  return value
    .normalize("NFD")
    .toLowerCase()
    .replace(/[\u0300-\u036f'’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
}

export function searchLibrary(books: readonly Book[], query: string) {
  const key = searchKey(query)
  if (!key) return []
  const terms = key.split(" ")
  const matches: { book: Book; score: number }[] = []
  for (const book of books) {
    const title = searchKey(book.title)
    const people = searchKey(
      [...book.authors, ...book.narrators].map(({ name }) => name).join(" "),
    )
    const subjects = searchKey(
      [
        book.subtitle,
        ...book.series.map(({ name }) => name),
        ...book.tags.map(({ name }) => name),
        ...book.collections.map(({ name }) => name),
      ].join(" "),
    )
    let score = title === key ? 10 : title.startsWith(key) ? 5 : 0
    for (const term of terms) {
      const weight = title.includes(term)
        ? 3
        : people.includes(term)
          ? 2
          : subjects.includes(term)
            ? 1
            : 0
      if (!weight) {
        score = 0
        break
      }
      score += weight
    }
    if (score) matches.push({ book, score })
  }
  return matches.sort((a, b) => b.score - a.score).map(({ book }) => book)
}

export function hasFormat(
  book: Book,
  format: (typeof formats)[number],
  downloaded: boolean,
) {
  const file = book[format]
  if (!file) return false
  if (downloaded) return file.downloadStatus === "DOWNLOADED"
  return (
    format !== "readaloud" ||
    book.readaloud?.status === "ALIGNED" ||
    file.downloadStatus === "DOWNLOADED"
  )
}

export function audioSeconds(book: Book, index: LibraryIndex) {
  const duration =
    book.audiobook?.duration ||
    book.readaloud?.duration ||
    index.durations.get(book.uuid)
  return duration && Number.isFinite(duration) && duration > 0
    ? duration
    : undefined
}

export function libraryBooks(
  books: readonly Book[],
  filter: LibraryFilter,
  index: LibraryIndex,
) {
  const now = index.now
  const result = books.filter((book) => {
    if (filter.downloaded || filter.format !== "all") {
      if (
        filter.format === "all"
          ? !formats.some((format) => hasFormat(book, format, true))
          : !hasFormat(book, filter.format, filter.downloaded)
      )
        return false
    }
    if (filter.status !== "All") {
      const paused = isPaused(book, now, index.personal.get(book.uuid))
      const status = paused
        ? "Paused"
        : isInProgress(book)
          ? "Reading"
          : (book.status?.name ?? "To read")
      if (filter.status !== status) return false
    }
    if (filter.series === "Standalone" && book.series.length) return false
    if (filter.series === "In a series" && !book.series.length) return false
    if (filter.series === "Next in series" && !index.next.has(book.uuid))
      return false
    if (filter.shortlisted && !index.shortlist.has(book.uuid)) return false
    if (filter.xray && !index.xray.has(book.uuid)) return false
    if (filter.shelf && !index.shelves.get(filter.shelf)?.has(book.uuid))
      return false
    if (
      filter.author &&
      !book.authors.some((author) => author.name === filter.author)
    )
      return false
    if (
      filter.narrator &&
      !book.narrators.some((narrator) => narrator.name === filter.narrator)
    )
      return false
    if (
      filter.collection &&
      !book.collections.some(
        (collection) => collection.uuid === filter.collection,
      )
    )
      return false
    if (filter.tag && !book.tags.some((tag) => tag.name === filter.tag))
      return false
    if (
      filter.myRating &&
      (book.userBookRating?.rating ?? -1) < filter.myRating
    )
      return false
    if (
      filter.listenerRating &&
      (book.listenerRating?.average ?? -1) < filter.listenerRating
    )
      return false
    if (
      filter.maxHours &&
      (audioSeconds(book, index) ?? Infinity) >= filter.maxHours * 3600
    )
      return false
    return true
  })
  const lastOpened = (book: Book) =>
    Math.max(
      book.position?.timestamp ?? 0,
      index.personal.get(book.uuid)?.openedAt ?? 0,
    )
  const author = (book: Book) =>
    book.authors[0]?.fileAs || book.authors[0]?.name || ""
  function compare(a: Book, b: Book) {
    switch (filter.sort) {
      case "Title":
        return 0
      case "Recently added":
        return b.createdAt.localeCompare(a.createdAt)
      case "Recently opened":
        return lastOpened(b) - lastOpened(a)
      case "Progress":
        return progressOf(b) - progressOf(a)
      case "Author":
        return author(a).localeCompare(author(b))
      case "Series order": {
        const left = getFeaturedSeries(a)
        const right = getFeaturedSeries(b)
        if (!left || !right) return Number(!!right) - Number(!!left)
        return (
          (left.name ?? "").localeCompare(right.name ?? "") ||
          (left.position ?? Infinity) - (right.position ?? Infinity)
        )
      }
      case "Shortest first":
        return (
          (audioSeconds(a, index) ?? Infinity) -
          (audioSeconds(b, index) ?? Infinity)
        )
      case "Longest first":
        return (audioSeconds(b, index) ?? 0) - (audioSeconds(a, index) ?? 0)
      case "My rating":
        return (
          (b.userBookRating?.rating ?? -1) - (a.userBookRating?.rating ?? -1)
        )
      case "Listener rating":
        return (
          (b.listenerRating?.average ?? -1) - (a.listenerRating?.average ?? -1)
        )
      case "Shortlist order":
        return (
          (index.shortlist.get(a.uuid) ?? Infinity) -
          (index.shortlist.get(b.uuid) ?? Infinity)
        )
    }
  }
  const matches = filter.query.trim()
    ? searchLibrary(result, filter.query)
    : result
  return matches.sort(
    (a, b) =>
      compare(a, b) ||
      a.title.localeCompare(b.title) ||
      a.uuid.localeCompare(b.uuid),
  )
}
