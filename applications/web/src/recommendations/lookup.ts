import { getCatalog } from "@/catalog"
import {
  isFullEdition,
  mainTitle,
  normalizeText,
  primarySeries,
  sameWorkAllowingInitials,
  surnameKey,
  workIdentity,
} from "@/catalog/normalize"
import { type CatalogSeries, type CatalogWork } from "@/catalog/types"
import { getBooks } from "@/database/books"
import { findLibraryCopies, findWorkInLibrary } from "@/requests/library"
import { type UUID } from "@/uuid"

import { isReleased, nextInSeries, readableLanguage } from "./candidates"
import { type ReaderData } from "./reader"
import {
  type AskCard,
  type AskQuestion,
  type AskResult,
  type PickSeries,
  type PickWork,
} from "./types"

export function toPickWork(work: CatalogWork): PickWork {
  const series = primarySeries(work.series)
  return {
    title: work.title,
    authors: work.authors,
    series: series ? { name: series.name, position: series.position } : null,
    language: work.language,
    ids: { ...work.ids, catalog: work.key },
    key: work.key,
    coverUrl: work.coverUrl,
    releaseDate: work.releaseDate,
    runtimeMinutes: work.runtimeMinutes,
    pages: work.pages,
    narrators: work.narrators,
    description: work.description ? work.description.slice(0, 800) : null,
  }
}

/** A book as the reader named it. */
export type BookQuery = {
  title: string
  author: string | null
  series: string | null
  number: number | null
}

/** What the reader already has of a book, without saying whose copy it is. */
export async function card(
  userId: UUID,
  work: CatalogWork,
  series: PickSeries | null,
): Promise<AskCard> {
  const pickWork = toPickWork(work)
  const { mine, elsewhere } = await findLibraryCopies(pickWork, userId)
  const own = mine[0]
  if (own) {
    const [book] = await getBooks([own.bookUuid], userId)
    const toRead = book?.status?.name.toLowerCase() === "to read"
    return {
      work: pickWork,
      series,
      state: toRead ? "to_read" : "on_shelf",
      bookUuid: own.bookUuid,
    }
  }
  const household = elsewhere[0]
  return {
    work: pickWork,
    series,
    state: household ? "household" : "get",
    bookUuid: household?.bookUuid ?? null,
  }
}

function usable(work: CatalogWork): boolean {
  return isReleased(work) && readableLanguage(work)
}

/** One distinct work per identity, in the catalog's order. */
function distinct(works: CatalogWork[]): CatalogWork[] {
  const seen = new Set<string>()
  return works.filter((work) => {
    const identity = workIdentity(work.title, work.authors)
    if (seen.has(identity)) return false
    seen.add(identity)
    return true
  })
}

export type Found =
  | { kind: "card"; work: CatalogWork; series: PickSeries | null }
  | { kind: "question"; asked: string; works: CatalogWork[] }
  | { kind: "missing"; asked: string }

export function toPickSeries(
  series: CatalogSeries,
  position: number,
): PickSeries {
  return {
    name: series.name,
    position,
    books: series.books.length,
    latestReleaseYear: series.latestReleaseDate
      ? Number(series.latestReleaseDate.slice(0, 4))
      : null,
  }
}

/** Where a work sits in its main series, when the catalog lists one. */
async function seriesOf(work: CatalogWork): Promise<PickSeries | null> {
  const ref = work.series[0]
  if (!ref) return null
  const series = (await getCatalog().getSeries([ref.key])).get(ref.key)
  const entry = series?.books.find((book) => book.work.key === work.key)
  return series && entry ? toPickSeries(series, entry.position) : null
}

function sameSeriesName(a: string, b: string): boolean {
  const x = normalizeText(a)
  const y = normalizeText(b)
  return x.includes(y) || y.includes(x)
}

/**
 * A book of a named series: the numbered one ("Expanse #4"), or with no
 * number the next one this reader has not read ("the next Expanse book").
 */
async function seriesBook(
  data: ReaderData,
  series: string,
  number: number | null,
  author: string | null,
): Promise<Found> {
  const catalog = getCatalog()
  const asked =
    number == null ? `the next ${series} book` : `${series} #${number}`
  const [byTitle, byAuthor] = await Promise.all([
    catalog.search({ title: series, author, limit: 10 }),
    author ? catalog.worksByAuthor(author, 50) : Promise.resolve([]),
  ])
  const hits = [...byTitle, ...byAuthor]
  // "Frontlines" is the series of that name, not "Frontlines: Evolution".
  const named = (refs: CatalogWork["series"]) => [
    ...refs.filter(
      (each) => normalizeText(each.name) === normalizeText(series),
    ),
    ...refs.filter((each) => sameSeriesName(each.name, series)),
  ]
  // The listing the reader's own books sit in comes first. A catalog can hold
  // several listings under one name (box sets, other editions), some empty.
  const keys = [
    ...data.books.flatMap((book) =>
      book.series?.key && sameSeriesName(book.series.name, series)
        ? [book.series.key]
        : [],
    ),
    ...named(hits.flatMap((work) => work.series)).map((ref) => ref.key),
  ]
  // Ebook-only matches carry no series: look a few of them up again.
  if (!keys.length) {
    const resolved = await Promise.all(
      hits
        .filter((work) => !work.series.length)
        .slice(0, 3)
        .map((hit) =>
          catalog.resolve({ title: hit.title, authors: hit.authors }),
        ),
    )
    keys.push(
      ...resolved.flatMap((each) =>
        named(each?.work.series ?? []).map((ref) => ref.key),
      ),
    )
  }
  const unique = [...new Set(keys)].slice(0, 6)
  if (!unique.length) return { kind: "missing", asked }
  const listings = await catalog.getSeries(unique)
  const found = unique
    .map((key) => listings.get(key))
    .find((listing) => !!listing?.books.length)
  if (!found) return { kind: "missing", asked }
  const entry =
    number == null
      ? nextInSeries(found, data)
      : (found.books.find((book) => book.position === number) ?? null)
  if (!entry || !usable(entry.work)) return { kind: "missing", asked }
  return {
    kind: "card",
    work: entry.work,
    series: toPickSeries(found, entry.position),
  }
}

/**
 * The book a typed title names. With an author, the catalog must agree on
 * both. Without one, a single work by that title is the answer; several
 * works by different authors become a question; nothing close is "not
 * found", never a guess.
 */
async function titleBook(book: BookQuery): Promise<Found> {
  const catalog = getCatalog()
  const asked = book.author ? `${book.title} by ${book.author}` : book.title
  const author = book.author
  if (author) {
    const resolved = await catalog.resolve({
      title: book.title,
      authors: [author],
    })
    // A dramatized or abridged edition: look for the book itself below.
    if (resolved && usable(resolved.work) && isFullEdition(resolved.work)) {
      return { kind: "card", work: resolved.work, series: null }
    }
  }
  let found = (
    await catalog.search({ title: book.title, author, limit: 8 })
  ).filter(usable)
  // Pages and models shorten author names ("K. Wagers" for "K. B.
  // Wagers"): search the title alone and keep that person's book.
  if (!found.length && author) {
    found = (await catalog.search({ title: book.title, limit: 10 })).filter(
      (work) =>
        usable(work) &&
        sameWorkAllowingInitials(work, {
          title: book.title,
          authors: [author],
        }),
    )
  }
  const full = found.filter(isFullEdition)
  const hits = distinct(full.length ? full : found)
  if (!hits.length) return { kind: "missing", asked }
  const wanted = mainTitle(book.title)
  const exact = hits.filter((work) => mainTitle(work.title) === wanted)
  // Editions under one surname are one book ("Rafael" and "Raphael"
  // Sabatini, or a full-cast edition listing its adapter second).
  const surnames = new Set(
    exact.map((work) => surnameKey(work.authors[0] ?? "")),
  )
  const [only] = exact
  if (only && surnames.size === 1) {
    return { kind: "card", work: only, series: null }
  }
  if (exact.length > 1) {
    return { kind: "question", asked, works: exact.slice(0, 4) }
  }
  const close = hits.filter(
    (work) =>
      mainTitle(work.title).includes(wanted) ||
      wanted.includes(mainTitle(work.title)),
  )
  const [closest] = close
  if (close.length === 1 && closest) {
    return { kind: "card", work: closest, series: null }
  }
  if (close.length > 1) {
    return { kind: "question", asked, works: close.slice(0, 4) }
  }
  return { kind: "missing", asked }
}

/**
 * A named book: by its series position when the reader named a series
 * ("Expanse #4", "the next Expanse book"), otherwise by its title, with the
 * series as a fallback when the title does not resolve.
 */
export async function findBook(
  data: ReaderData,
  book: BookQuery,
): Promise<Found> {
  const series = book.series
  // A typed series position is what the reader asked for; a title the
  // model filled in for it may be wrong, so the position comes first.
  const seriesNamed =
    !!series &&
    (book.number != null ||
      normalizeText(book.title).includes(normalizeText(series)) ||
      !book.title.trim())
  // The author of a series the reader has read, when they did not name one.
  const author =
    book.author ??
    (series
      ? (data.books.find(
          (each) => each.series && sameSeriesName(each.series.name, series),
        )?.authors[0] ?? null)
      : null)
  if (series && seriesNamed) {
    return await seriesBook(data, series, book.number, author)
  }
  const byTitle = await titleBook(book)
  if (byTitle.kind === "card") {
    return { ...byTitle, series: await seriesOf(byTitle.work) }
  }
  if (series && book.number != null) {
    const found = await seriesBook(data, series, book.number, author)
    if (found.kind !== "missing") return found
  }
  return byTitle
}

/** The finished book the reader named, if it is in their library. */
export async function libraryBook(
  userId: UUID,
  book: Pick<BookQuery, "title" | "author">,
): Promise<{ bookUuid: UUID; title: string; read: boolean } | null> {
  const [match] = await findWorkInLibrary(
    { title: book.title, authors: book.author ? [book.author] : [] },
    userId,
  )
  if (!match) return null
  return {
    bookUuid: match.uuid,
    title: match.title,
    read: match.status?.name.toLowerCase() === "read",
  }
}

/** Cards for the books the reader named, looked up together, in order. */
export async function findBooks(
  userId: UUID,
  data: ReaderData,
  books: BookQuery[],
): Promise<Extract<AskResult, { intent: "get" }>> {
  const found = await Promise.all(
    books.slice(0, 10).map((book) => findBook(data, book)),
  )
  const cards: AskCard[] = []
  const questions: AskQuestion[] = []
  const notFound: string[] = []
  for (const each of found) {
    if (each.kind === "card") {
      cards.push(await card(userId, each.work, each.series))
    } else if (each.kind === "question") {
      questions.push({
        asked: each.asked,
        choices: await Promise.all(
          each.works.map((work) => card(userId, work, null)),
        ),
      })
    } else {
      notFound.push(each.asked)
    }
  }
  return { intent: "get", cards, questions, notFound }
}
