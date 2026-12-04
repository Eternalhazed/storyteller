import { getBookRequestsForUser } from "@/database/bookRequests"
import { getSeriesByUuid } from "@/database/series"
import { getReaderSeriesSummaries } from "@/database/seriesCatalogs"
import { matchesRequestedWork } from "@/requests/library"
import { type ChosenWork } from "@/requests/types"
import { type UUID } from "@/uuid"

import { refreshSeriesSummary } from "./seriesSummary"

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
  const series = await getSeriesByUuid(seriesUuid, userId)
  if (!series) return null

  if (!(await refreshSeriesSummary(seriesUuid))) return null
  const [summary] = await getReaderSeriesSummaries(userId, seriesUuid)
  if (!summary) return null
  if (summary.status === "not_found") {
    return { status: "not_found", name: series.name }
  }

  const placed = new Map<number, UUID>()
  for (const bookUuid of Object.keys(summary.copies) as UUID[]) {
    const position = summary.copies[bookUuid]
    if (position !== undefined && !placed.has(position)) {
      placed.set(position, bookUuid)
    }
  }
  const requests = await getBookRequestsForUser(userId, { open: true })
  return {
    status: "found",
    name: series.name,
    books: summary.books.map((book) => {
      const { work, position } = book
      const request = requests.find(({ chosenWork }) =>
        matchesRequestedWork(work, chosenWork),
      )
      return {
        ...book,
        bookUuid: placed.get(position) ?? null,
        requestUuid: request?.uuid ?? null,
      }
    }),
  }
}
