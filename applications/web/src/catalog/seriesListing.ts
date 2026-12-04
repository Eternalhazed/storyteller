import { getBookRequestsForUser } from "@/database/bookRequests"
import { getBooks } from "@/database/books"
import { getSeriesByUuid } from "@/database/series"
import { isReleased } from "@/recommendations/candidates"
import { type ChosenWork } from "@/requests/types"
import { type UUID } from "@/uuid"

import { findCatalogSeries, matchesSeriesWork } from "./findSeries"
import { authorKey } from "./normalize"

export type SeriesCatalogBook = {
  position: number
  coverUrl: string | null
  releaseDate: string | null
  released: boolean
  bookUuid: UUID | null
  requestUuid: UUID | null
  work: ChosenWork & {
    series: { name: string; position: number }
    language: string | null
    ids: Record<string, string>
  }
}

export type SeriesCatalogResult =
  | { status: "found"; name: string; books: SeriesCatalogBook[] }
  | { status: "not_found"; name: string }

/** The catalog's main sequence, annotated only with the reader's own copies and requests. */
export async function getReaderSeriesCatalog(
  userId: UUID,
  seriesUuid: UUID,
): Promise<SeriesCatalogResult | null> {
  const [series, books] = await Promise.all([
    getSeriesByUuid(seriesUuid, userId),
    getBooks(null, userId, { series: seriesUuid }),
  ])
  if (!series) return null

  const authorCounts = new Map<string, { name: string; count: number }>()
  let author: { name: string; count: number } | undefined
  const owned = books.map((book) => {
    const authors = book.authors.map(({ name }) => name)
    for (const name of authors) {
      const key = authorKey(name)
      if (!key) continue
      const count = authorCounts.get(key) ?? { name, count: 0 }
      count.count++
      authorCounts.set(key, count)
      if (!author || count.count > author.count) author = count
    }
    const membership = book.series.find(({ uuid }) => uuid === seriesUuid)
    return {
      uuid: book.uuid,
      title: book.title,
      authors,
      series: {
        name: series.name,
        key: null,
        position: membership?.position ?? null,
      },
    }
  })
  const listing = await findCatalogSeries(
    series.name,
    author?.name ?? null,
    owned,
  )
  if (!listing) return { status: "not_found", name: series.name }

  const requests = await getBookRequestsForUser(userId, { open: true })
  const positions = new Map<number, UUID>()
  const usedCopies = new Set<UUID>()
  // Reserve numbered copies first so a title fallback can't reuse one in a different row.
  for (const { position, work } of listing.books) {
    const matches = owned.filter((book) => book.series.position === position)
    const copy =
      matches.find((book) => matchesSeriesWork(work, book)) ?? matches[0]
    if (!copy) continue
    positions.set(position, copy.uuid)
    usedCopies.add(copy.uuid)
  }
  return {
    status: "found",
    name: series.name,
    books: listing.books.map(({ work, position }) => {
      let bookUuid = positions.get(position) ?? null
      if (!bookUuid) {
        const copy = owned.find(
          (book) => !usedCopies.has(book.uuid) && matchesSeriesWork(work, book),
        )
        if (copy) {
          bookUuid = copy.uuid
          usedCopies.add(bookUuid)
        }
      }
      const request = requests.find(
        ({ chosenWork }) =>
          chosenWork.ids?.["catalog"] === work.key ||
          matchesSeriesWork(work, chosenWork) ||
          chosenWork.altTitles?.some((title) =>
            matchesSeriesWork(work, { title, authors: chosenWork.authors }),
          ),
      )
      return {
        position,
        coverUrl: work.coverUrl,
        releaseDate: work.releaseDate,
        released: isReleased(work),
        bookUuid,
        requestUuid: request?.uuid ?? null,
        work: {
          title: work.title,
          authors: work.authors,
          series: { name: listing.name, position },
          language: work.language,
          ids: { ...work.ids, catalog: work.key },
        },
      }
    }),
  }
}
