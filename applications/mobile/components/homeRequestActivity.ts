import type { RequestView } from "@storyteller/web/src/requests/http"
import type { ReaderSync } from "@storyteller/web/src/syncs"

import { homeRequestStatus, homeSyncStatus } from "./homeRequestStatus"

type SummaryRequest = Pick<RequestView, "work" | "ebook" | "audio" | "sync">
type SummaryItem = { request: SummaryRequest } | { sync: ReaderSync }

export function isActiveNarrationSync(status: RequestView["sync"]["status"]) {
  return status === "queued" || status === "syncing"
}

export function hasActiveHomeActivity(
  requests: readonly SummaryRequest[] = [],
  syncs: readonly ReaderSync[] = [],
) {
  return (
    requests.some(
      ({ ebook, audio, sync }) =>
        ebook.status === "downloading" ||
        audio.status === "downloading" ||
        ebook.status === "importing" ||
        audio.status === "importing" ||
        isActiveNarrationSync(sync.status),
    ) || syncs.some(({ status }) => isActiveNarrationSync(status))
  )
}

export function mergeHomeRequestActivity<Server>(
  server: Server,
  requests: readonly RequestView[] = [],
  syncs: readonly ReaderSync[] = [],
) {
  // The endpoint excludes open requests, but the two queries can temporarily
  // represent different snapshots. Prefer a request's richer card and actions.
  const requested = new Set(requests.map(({ bookUuid }) => bookUuid))
  return [
    ...requests.map((request) => ({ server, request })),
    ...syncs
      .filter(({ bookUuid }) => !requested.has(bookUuid))
      .map((sync) => ({ server, sync })),
  ]
}

export function getHomeRequestActivity<T extends SummaryItem>(
  items: readonly T[],
) {
  const lead = items[0]
  if (!lead) return null

  const { title, label, percent } =
    "request" in lead
      ? { title: lead.request.work.title, ...homeRequestStatus(lead.request) }
      : {
          title: lead.sync.title,
          ...homeSyncStatus(lead.sync.status, lead.sync),
        }
  const heading =
    items.length > 1 ? `${items.length} in progress · ${title}` : title
  return {
    summary: `${heading} ${label}`,
    heading,
    covers: items.slice(0, 3),
    label,
    percent,
  }
}
