import { type RequestView } from "@/requests/http"
import { type UUID } from "@/uuid"

import { type SeriesCatalogBook } from "./seriesListing"

/** One book of a series' main sequence, as the catalog lists it. */
export type SeriesSummaryBook = Omit<
  SeriesCatalogBook,
  "bookUuid" | "requestUuid"
>

/**
 * The catalog's main sequence for one library series, with the catalog
 * position of each of the reader's own copies. The server stores these and
 * refreshes them daily, so the app can say "Book 3 of 24" and name the next
 * book everywhere, offline, without a lookup per card.
 */
export type SeriesSummary = {
  /** The library series. */
  uuid: UUID
  status: "found" | "not_found"
  /** ISO 8601, UTC: when the server last checked the catalog. */
  checkedAt: string
  /** Catalog order; empty when the catalog does not list the series. */
  books: SeriesSummaryBook[]
  /**
   * The catalog position of each of the reader's visible books in this
   * series that the server matched. Libraries and catalogs can number a
   * series differently; this is the number "Get" acts on.
   */
  copies: Record<UUID, number>
}

/** `GET /api/v2/series/catalogs`: every series visible to the reader that has been checked. */
export type SeriesSummariesResponse = { series: SeriesSummary[] }

/** `GET`/`PUT /api/v2/series/:uuid/automation`, per reader. Both default to off. */
export type SeriesAutomation = {
  /** When the reader starts book N, get N+1 if they don't have it. */
  keepNextReady: boolean
  /** When an announced book comes out, get it. */
  getNewReleases: boolean
}

export type SeriesBatchSkip = {
  position: number
  title: string
  reason: "owned" | "requested" | "unreleased" | "not-found"
}

/** `POST /api/v2/requests/series`: what was asked for, and what was not and why. */
export type SeriesBatchResponse = {
  requests: RequestView[]
  skipped: SeriesBatchSkip[]
}
