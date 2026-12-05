import { getSeriesByUuid } from "@/database/series"
import {
  type StoredSeriesSummary,
  getSeriesCatalogBooks,
  getStaleSeriesCatalogs,
  saveSeriesSummary,
} from "@/database/seriesCatalogs"
import { logger } from "@/logging"
import { isReleased } from "@/recommendations/candidates"
import { advanceRequests, getRequestRuntime } from "@/requests/runtime"
import { runSeriesAutomation } from "@/requests/seriesAutomation"
import { type UUID } from "@/uuid"

import { cacheTtl } from "./cache"
import { findCatalogSeries, matchesSeriesWork } from "./findSeries"
import { refreshStaleLibraryRatings } from "./libraryRatings"
import { authorKey } from "./normalize"

async function loadSeriesSummary(
  uuid: UUID,
): Promise<StoredSeriesSummary | null> {
  const series = await getSeriesByUuid(uuid)
  if (!series) return null
  const books = await getSeriesCatalogBooks(uuid)
  if (!books.length) return null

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
    return {
      uuid: book.uuid,
      title: book.title,
      authors,
      series: { name: series.name, key: null, position: book.position },
    }
  })
  const listing = await findCatalogSeries(
    series.name,
    author?.name ?? null,
    owned,
  )
  const checkedAt = new Date().toISOString()
  if (!listing)
    return { uuid, status: "not_found", checkedAt, books: [], titleMatches: {} }

  const titleMatches: StoredSeriesSummary["titleMatches"] = {}
  for (const { position, work } of listing.books) {
    for (const book of owned) {
      if (
        titleMatches[book.uuid] === undefined &&
        matchesSeriesWork(work, book)
      ) {
        titleMatches[book.uuid] = position
      }
    }
  }

  return {
    uuid,
    status: "found",
    checkedAt,
    titleMatches,
    books: listing.books.map(({ position, work }) => ({
      position,
      coverUrl: work.coverUrl,
      releaseDate: work.releaseDate,
      released: isReleased(work),
      work: {
        title: work.title,
        authors: work.authors,
        series: { name: listing.name, position },
        language: work.language,
        ids: { ...work.ids, catalog: work.key },
      },
    })),
  }
}

const refreshing = new Map<UUID, Promise<StoredSeriesSummary | null>>()

export function refreshSeriesSummary(
  uuid: UUID,
): Promise<StoredSeriesSummary | null> {
  const existing = refreshing.get(uuid)
  if (existing) return existing
  const refresh = loadSeriesSummary(uuid)
    .then(async (summary) => {
      if (summary) await saveSeriesSummary(summary)
      return summary
    })
    .finally(() => refreshing.delete(uuid))
  refreshing.set(uuid, refresh)
  return refresh
}

export async function refreshStaleSeriesSummaries(
  now = Date.now(),
): Promise<void> {
  const due = await getStaleSeriesCatalogs(
    new Date(now - cacheTtl.series).toISOString(),
  )
  // Work through the library in order instead of queuing a burst of catalog requests.
  for (const { uuid } of due) {
    try {
      await refreshSeriesSummary(uuid)
    } catch (err) {
      logger.warn({ err, seriesUuid: uuid }, "Failed to refresh series catalog")
    }
  }
}

const TICK_MS = 10 * 60_000

declare global {
  // eslint-disable-next-line no-var
  var seriesSummaryScheduler: NodeJS.Timeout | undefined
}

export function startSeriesSummaryScheduler(): void {
  if (globalThis.seriesSummaryScheduler) return
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    const ratings = refreshStaleLibraryRatings().catch((err: unknown) => {
      logger.error({ err }, "Library ratings check failed")
    })
    try {
      await refreshStaleSeriesSummaries()
      const runtime = getRequestRuntime()
      if (runtime && (await runSeriesAutomation(runtime.adapter))) {
        void advanceRequests()
      }
    } catch (err) {
      logger.error({ err }, "Series catalog or automation check failed")
    } finally {
      await ratings
      running = false
    }
  }
  globalThis.seriesSummaryScheduler = setInterval(
    () => void tick(),
    TICK_MS,
  ).unref()
  void tick()
}
