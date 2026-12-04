import { isPresent } from "@/assets/library/deliver"
import { matchesSeriesWork } from "@/catalog/findSeries"
import {
  type BookWithRelations,
  getBooks,
  isBookVisibleTo,
} from "@/database/books"
import { addBooksToCollections } from "@/database/collections"
import { type UUID } from "@/uuid"

import { normalize } from "./matching"
import { RequestError, getRequestCollection } from "./service"
import { type ChosenWork } from "./types"

/**
 * The title without a subtitle: "Moby Dick; Or, The Whale" and "Moby Dick"
 * name the same work, whichever the catalog or the file carries.
 */
function mainTitle(title: string): string {
  return normalize(title.split(/[:;(]/)[0] ?? title)
}

function isWork(book: BookWithRelations, work: ChosenWork): boolean {
  const titles = new Set(
    [work.title, ...(work.altTitles ?? [])].map(mainTitle).filter(Boolean),
  )
  if (!titles.has(mainTitle(book.title))) return false
  if (!work.authors.length) return true
  const authors = new Set(work.authors.map(normalize))
  return book.authors.some((author) => authors.has(normalize(author.name)))
}

export function matchesRequestedWork(
  work: ChosenWork,
  chosenWork: ChosenWork,
): boolean {
  const key = work.ids?.["catalog"]
  return (
    (!!key && chosenWork.ids?.["catalog"] === key) ||
    matchesSeriesWork(work, chosenWork) ||
    (chosenWork.altTitles?.some((title) =>
      matchesSeriesWork(work, { title, authors: chosenWork.authors }),
    ) ??
      false)
  )
}

export type LibraryCopy = {
  bookUuid: UUID
  ebook: boolean
  audiobook: boolean
  readaloud: boolean
}

function copyOf(book: BookWithRelations): LibraryCopy {
  return {
    bookUuid: book.uuid,
    ebook: isPresent(book.ebook),
    audiobook: isPresent(book.audiobook),
    readaloud: isPresent(book.readaloud),
  }
}

/**
 * Library books that are this work, whatever punctuation their titles use
 * ("HMS Surprise" for "H.M.S. Surprise"): looked up by title and by the
 * author's surname, then compared. Only books `userId` can see, when given.
 */
export async function findWorkInLibrary(
  work: ChosenWork,
  userId?: UUID,
): Promise<BookWithRelations[]> {
  const terms = new Set([work.title, ...(work.altTitles ?? [])])
  const surname = work.authors[0]?.trim().split(/\s+/).at(-1)
  if (surname && surname.length > 2) terms.add(surname)
  const found = new Map<UUID, BookWithRelations>()
  for (const term of terms) {
    for (const book of await getBooks(null, userId, { search: term })) {
      found.set(book.uuid, book)
    }
  }
  return [...found.values()].filter((book) => isWork(book, work))
}

/**
 * Copies of the confirmed work already in the library: on the reader's own
 * shelves, and on shelves they cannot see. Of the latter only the id and the
 * formats are returned, enough to offer "Add to my shelf".
 */
export async function findLibraryCopies(
  work: ChosenWork,
  userId: UUID,
): Promise<{ mine: LibraryCopy[]; elsewhere: LibraryCopy[] }> {
  const candidates = await findWorkInLibrary(work)
  const mine: LibraryCopy[] = []
  const elsewhere: LibraryCopy[] = []
  for (const book of candidates) {
    if (await isBookVisibleTo(book.uuid, userId)) mine.push(copyOf(book))
    else elsewhere.push(copyOf(book))
  }
  return { mine, elsewhere }
}

/** Narrators of the reader's books in a series, to match their edition. */
export async function getEditionNarrators(
  userId: UUID,
  seriesUuid: UUID | null | undefined,
): Promise<string[]> {
  if (!seriesUuid) return []
  const books = await getBooks(null, userId, { series: seriesUuid })
  return [
    ...new Set(books.flatMap((book) => book.narrators.map((n) => n.name))),
  ]
}

/**
 * Put a copy of the confirmed work that is on another reader's shelf onto
 * the reader's own: the files are shared, nothing else of theirs is. Only a
 * copy that matches the work can be added this way.
 */
export async function addCopyToShelf(
  userId: UUID,
  work: ChosenWork,
  bookUuid: UUID,
): Promise<void> {
  const collection = await getRequestCollection(userId)
  if (!collection) {
    throw new RequestError(
      "Choose the shelf your requested books go on first",
      409,
      "no-collection",
    )
  }
  const { elsewhere, mine } = await findLibraryCopies(work, userId)
  if (mine.some((copy) => copy.bookUuid === bookUuid)) return
  if (!elsewhere.some((copy) => copy.bookUuid === bookUuid)) {
    throw new RequestError("No such copy of this book", 404, "not-found")
  }
  await addBooksToCollections([collection], [bookUuid])
}
