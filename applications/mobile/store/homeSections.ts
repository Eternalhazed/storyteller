import { type SeriesSummaryBook } from "@storyteller/web/src/catalog/seriesSummaryTypes"

import { type UUID } from "@/uuid"

import { isPeriodical, isPeriodicalsCollection } from "./periodicals"
import { type BookPersonalization } from "./readingPersonalization"

const DAY = 24 * 60 * 60 * 1000

/** Opened this recently: a book you're actively going between. */
const ALSO_READING_DAYS = 14
/** Untouched this long: the book is paused rather than in progress. */
export const PAUSED_DAYS = 60
export const NEARLY_DONE_FROM = 0.5
export const NEARLY_DONE_IDLE_DAYS = 14

export type HomeBook = {
  uuid: UUID
  title: string
  createdAt: string
  status: { name: string } | null
  position: {
    timestamp: number
    locator: { locations?: { totalProgression?: number } }
  } | null
  series: readonly { uuid: string; position: number | null }[]
  collections: readonly { uuid: string; name: string }[]
}

export type HomeCatalogItem = {
  catalog: SeriesSummaryBook
  serverUuid: UUID
  seriesUuid: UUID
  released: boolean
  releasedCount: number
}

export type HomeSeriesGap = {
  seriesUuid: string
  serverUuid: UUID | null
  seriesName: string
  missingPosition: number
  known: boolean
}

type OwnedHomeItem<Book> = {
  book: Book
  reason?: string | null
  seriesUuid?: string
}

export type HomeItem<Book> =
  | OwnedHomeItem<Book>
  | HomeCatalogItem
  | HomeSeriesGap

export type HomeSection<Book> = {
  /** A built-in, collection, or saved-shelf id. */
  id: string
  /** The preference id that shows, hides and orders this section. */
  preferenceId: string
  title: string
  items: HomeItem<Book>[]
  viewAll: { pathname: string; params?: Record<string, string> } | null
  /** Count in the destination, before Home-only deduping or preview limits. */
  total?: number
}

export type HomeInputs<Book extends HomeBook> = {
  books: readonly Book[]
  now: number
  /** The book on the Continue card. It is never suppressed by another row. */
  continueBookUuid: UUID | null
  shortlist: readonly UUID[]
  /** The next catalog or local book per started series, most recently active first. */
  seriesNext: readonly (
    | { bookUuid: UUID; reason: string; seriesUuid?: string }
    | HomeCatalogItem
    | HomeSeriesGap
  )[]
  /** The first owned book of each series not started yet. */
  seriesStarts: readonly { bookUuid: UUID; reason: string }[]
  /** The account's shelves from the web app, other than the Shortlist. */
  shelves: readonly { uuid: string; name: string; bookUuids: readonly UUID[] }[]
  libraryShelves?: readonly {
    id: string
    title: string
    books: readonly Book[]
  }[]
  personalization?: ReadonlyMap<UUID, BookPersonalization>
  previewSize?: number
  collections: readonly { uuid: string; name: string }[]
  order: readonly string[]
  hidden: readonly string[]
  /** Show suggested books only in the first row that claims them. */
  dedupe: boolean
}

/** These sections claim their books, including the reader-curated Shortlist. */
const DEDUPED: Record<string, true> = {
  continue: true,
  jumpBackIn: true,
  shortlist: true,
  nextInSeries: true,
  nearlyDone: true,
  startSeries: true,
  toRead: true,
  recentlyAdded: true,
}

export function progressOf(book: HomeBook) {
  const progress = book.position?.locator.locations?.totalProgression
  return typeof progress === "number" && Number.isFinite(progress)
    ? Math.min(1, Math.max(0, progress))
    : 0
}

export function percent(progress: number) {
  return `${Math.round(progress * 100)}%`
}

export function timeAgo(then: number, now: number) {
  const days = Math.floor((now - then) / DAY)
  if (days <= 0) return "today"
  if (days === 1) return "yesterday"
  if (days < 60) return `${days} days ago`
  const months = Math.round(days / 30)
  return months < 12 ? `${months} months ago` : "over a year ago"
}

function isFinished(book: HomeBook) {
  return book.status?.name === "Read"
}

/** Started and not finished: a "Reading" status or any progress. */
export function isInProgress(book: HomeBook) {
  return (
    !isFinished(book) &&
    (book.status?.name === "Reading" || progressOf(book) > 0)
  )
}

function lastOpened(book: HomeBook, personal?: BookPersonalization) {
  return Math.max(
    book.position?.timestamp ?? 0,
    personal?.openedAt ?? 0,
    personal?.restoredAt ?? 0,
  )
}

function byNewest(a: HomeBook, b: HomeBook) {
  return new Date(b.createdAt).valueOf() - new Date(a.createdAt).valueOf()
}

export function isPaused(
  book: HomeBook,
  now: number,
  personal?: BookPersonalization,
) {
  if (isFinished(book) || personal?.disposition === "removed") return false
  if (personal?.disposition === "paused") return true
  if (personal?.pinnedAt !== undefined) return false
  return (
    isInProgress(book) && now - lastOpened(book, personal) > PAUSED_DAYS * DAY
  )
}

export function isSetAside(book: HomeBook, personal?: BookPersonalization) {
  return (
    !isFinished(book) &&
    (personal?.disposition === "paused" || personal?.disposition === "removed")
  )
}

/**
 * Every Home section for these inputs, in the reader's order, without the
 * hidden ones. With `dedupe`, suggested books are left out of later
 * suggestion rows. The Shortlist, collections and web shelves stay intact.
 */
export function buildHomeSections<Book extends HomeBook>(
  inputs: HomeInputs<Book>,
): HomeSection<Book>[] {
  const { books, now } = inputs
  const byUuid = new Map(books.map((book) => [book.uuid, book]))
  const lookup = (uuids: readonly UUID[]) =>
    uuids.flatMap((uuid) => {
      const book = byUuid.get(uuid)
      return book ? [book] : []
    })
  const plain = (list: readonly Book[]) =>
    list.map((book) => ({ book, reason: null }))
  const reading = books.filter((book) => !isPeriodical(book))
  const personalization = inputs.personalization
  const setAside = (book: Book) =>
    isSetAside(book, personalization?.get(book.uuid))
  const openedAt = (book: Book) =>
    lastOpened(book, personalization?.get(book.uuid))
  const pinnedAt = (book: Book) =>
    personalization?.get(book.uuid)?.pinnedAt ?? 0

  const build: Record<string, () => HomeSection<Book>[]> = {
    continue: () => {
      const book = inputs.continueBookUuid
        ? byUuid.get(inputs.continueBookUuid)
        : undefined
      return [
        {
          id: "continue",
          preferenceId: "continue",
          title: "Continue",
          items: book ? [{ book, reason: null }] : [],
          viewAll: null,
        },
      ]
    },
    jumpBackIn: () => [
      {
        id: "jumpBackIn",
        preferenceId: "jumpBackIn",
        title: "Also reading",
        items: reading
          .filter((book) => {
            if (isFinished(book) || setAside(book)) return false
            const personal = personalization?.get(book.uuid)
            return (
              personal?.pinnedAt !== undefined ||
              ((isInProgress(book) ||
                personal?.session !== undefined ||
                personal?.disposition === "restored") &&
                now - openedAt(book) <= ALSO_READING_DAYS * DAY)
            )
          })
          .sort(
            (a, b) => pinnedAt(b) - pinnedAt(a) || openedAt(b) - openedAt(a),
          )
          .map((book) => {
            const opened = openedAt(book)
            const progress = progressOf(book)
            const personal = personalization?.get(book.uuid)
            return {
              book,
              reason: [
                personal?.pinnedAt !== undefined
                  ? "Pinned"
                  : opened > 0
                    ? `Opened ${timeAgo(opened, now)}`
                    : null,
                personal?.session
                  ? personal.session.mode === "reading"
                    ? "Read"
                    : "Listen"
                  : null,
                progress > 0 ? percent(progress) : null,
              ]
                .filter(Boolean)
                .join(" · "),
            }
          }),
        viewAll: {
          pathname: "/shelf/[type]",
          params: { type: "also-reading" },
        },
      },
    ],
    shortlist: () => [
      {
        id: "shortlist",
        preferenceId: "shortlist",
        title: "Shortlist",
        items: lookup(inputs.shortlist)
          .filter((book) => !isFinished(book))
          .map((book) => {
            const progress = progressOf(book)
            return { book, reason: progress > 0 ? percent(progress) : null }
          }),
        viewAll: { pathname: "/shortlist" },
      },
    ],
    nextInSeries: () => [
      {
        id: "nextInSeries",
        preferenceId: "nextInSeries",
        title: "Next in series",
        items: inputs.seriesNext.flatMap((item): HomeItem<Book>[] => {
          if (!("bookUuid" in item)) return [item]
          const book = byUuid.get(item.bookUuid)
          return book && !isFinished(book) && !setAside(book)
            ? [
                {
                  book,
                  reason: item.reason,
                  ...(item.seriesUuid ? { seriesUuid: item.seriesUuid } : {}),
                },
              ]
            : []
        }),
        viewAll: {
          pathname: "/shelf/[type]",
          params: { type: "next-in-series" },
        },
      },
    ],
    forYou: () => [
      {
        id: "forYou",
        preferenceId: "forYou",
        title: "For you",
        items: [],
        viewAll: null,
      },
    ],
    nearlyDone: () => [
      {
        id: "nearlyDone",
        preferenceId: "nearlyDone",
        title: "Nearly done",
        items: reading
          .filter(
            (book) =>
              isInProgress(book) &&
              progressOf(book) >= NEARLY_DONE_FROM &&
              !setAside(book) &&
              now - openedAt(book) > NEARLY_DONE_IDLE_DAYS * DAY,
          )
          .sort((a, b) => progressOf(b) - progressOf(a))
          .map((book) => ({
            book,
            reason: `${percent(progressOf(book))} · last opened ${timeAgo(openedAt(book), now)}`,
          })),
        viewAll: { pathname: "/shelf/[type]", params: { type: "nearly-done" } },
      },
    ],
    startSeries: () => [
      {
        id: "startSeries",
        preferenceId: "startSeries",
        title: "Start a new series",
        items: inputs.seriesStarts.flatMap(({ bookUuid, reason }) => {
          const book = byUuid.get(bookUuid)
          return book &&
            !isInProgress(book) &&
            !isFinished(book) &&
            !setAside(book)
            ? [{ book, reason }]
            : []
        }),
        viewAll: { pathname: "/series", params: { filter: "notStarted" } },
      },
    ],
    toRead: () => [
      {
        id: "toRead",
        preferenceId: "toRead",
        title: "To read",
        // Books in a series are offered by the series sections instead.
        items: plain(
          reading
            .filter(
              (book) =>
                book.status?.name === "To read" &&
                !isInProgress(book) &&
                !setAside(book) &&
                !book.series.some((series) => series.position !== null),
            )
            .sort(byNewest),
        ),
        viewAll: { pathname: "/shelf/[type]", params: { type: "to-read" } },
      },
    ],
    recentlyAdded: () => [
      {
        id: "recentlyAdded",
        preferenceId: "recentlyAdded",
        title: "Recently added",
        items: plain(reading.filter((book) => !setAside(book)).sort(byNewest)),
        viewAll: {
          pathname: "/shelf/[type]",
          params: { type: "recently-added" },
        },
      },
    ],
    magazines: () =>
      inputs.collections
        .filter(isPeriodicalsCollection)
        .map((collection) => collectionSection(collection, "magazines")),
    collections: () =>
      inputs.collections
        .filter((collection) => !isPeriodicalsCollection(collection))
        .map((collection) => collectionSection(collection, "collections")),
    paused: () => [
      {
        id: "paused",
        preferenceId: "paused",
        title: "Set aside",
        items: books
          .filter(
            (book) =>
              setAside(book) ||
              (!isPeriodical(book) &&
                isPaused(book, now, personalization?.get(book.uuid))),
          )
          .sort((a, b) => openedAt(b) - openedAt(a))
          .map((book) => ({
            book,
            reason:
              personalization?.get(book.uuid)?.disposition === "removed"
                ? "Removed from Also reading"
                : openedAt(book) > 0
                  ? `Paused · ${percent(progressOf(book))} · opened ${timeAgo(openedAt(book), now)}`
                  : "Paused",
          })),
        viewAll: { pathname: "/shelf/[type]", params: { type: "paused" } },
      },
    ],
  }

  function collectionSection(
    collection: { uuid: string; name: string },
    preferenceId: string,
  ): HomeSection<Book> {
    return {
      id: `collection:${collection.uuid}`,
      preferenceId,
      title: collection.name,
      items: plain(
        books
          .filter((book) =>
            book.collections.some(({ uuid }) => uuid === collection.uuid),
          )
          .sort(byNewest),
      ),
      viewAll: {
        pathname: "/collection/[uuid]",
        params: { uuid: collection.uuid },
      },
    }
  }

  for (const shelf of inputs.shelves) {
    build[`shelf:${shelf.uuid}`] = () => [
      {
        id: `shelf:${shelf.uuid}`,
        preferenceId: `shelf:${shelf.uuid}`,
        title: shelf.name,
        items: plain(lookup(shelf.bookUuids)),
        viewAll: {
          pathname: "/shelf/[type]",
          params: { type: "shelf", uuid: shelf.uuid },
        },
      },
    ]
  }

  for (const shelf of inputs.libraryShelves ?? []) {
    build[shelf.id] = () => [
      {
        id: shelf.id,
        preferenceId: shelf.id,
        title: shelf.title,
        items: plain(shelf.books),
        viewAll: { pathname: "/library", params: { shelf: shelf.id } },
      },
    ]
  }

  const claimed = new Set<UUID>()
  if (
    inputs.dedupe &&
    inputs.continueBookUuid &&
    !inputs.hidden.includes("continue")
  ) {
    claimed.add(inputs.continueBookUuid)
  }

  return resolveOrder(inputs.order, Object.keys(build))
    .filter((id) => !inputs.hidden.includes(id))
    .flatMap((id) => build[id]?.() ?? [])
    .map((section) => {
      const dedupe = inputs.dedupe && DEDUPED[section.preferenceId]
      const independent =
        section.preferenceId === "continue" ||
        section.preferenceId === "shortlist"
      const limit =
        inputs.previewSize === undefined
          ? Infinity
          : section.preferenceId === "jumpBackIn"
            ? Math.min(6, inputs.previewSize)
            : inputs.previewSize
      const shown: HomeItem<Book>[] = []
      for (const item of section.items) {
        if (shown.length >= limit) break
        if ("book" in item && dedupe) {
          if (!independent && claimed.has(item.book.uuid)) continue
          claimed.add(item.book.uuid)
        }
        shown.push(item)
      }
      return { ...section, items: shown, total: section.items.length }
    })
}

/**
 * The reader's saved order, with sections it doesn't mention yet (a new
 * built-in, or a shelf just made on the web) placed where they belong by
 * default: For you after Next in your series, shelves before To read.
 */
export function resolveOrder(
  saved: readonly string[],
  available: readonly string[],
): string[] {
  const order = saved.filter((id) => available.includes(id))
  for (const id of available) {
    if (id === "forYou") continue
    if (order.includes(id)) continue
    const before =
      id.startsWith("shelf:") || id.startsWith("local:")
        ? order.indexOf("toRead")
        : -1
    if (before === -1) order.push(id)
    else order.splice(before, 0, id)
  }
  if (available.includes("forYou") && !order.includes("forYou")) {
    const next = order.indexOf("nextInSeries")
    if (next === -1) order.push("forYou")
    else order.splice(next + 1, 0, "forYou")
  }
  return order
}
