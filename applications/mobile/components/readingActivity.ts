import type { RequestView } from "@storyteller/web/src/requests/http"
import type { ReaderSync } from "@storyteller/web/src/syncs"

import type { BookWithRelations } from "@/database/books"
import type { Server } from "@/database/servers"
import type {
  BookDownloadActivity,
  DownloadFormat,
} from "@/store/downloadLifecycle"
import { getRequestCard } from "@/store/requestCard"

import {
  getBookDownloadState,
  type BookDownloadState,
} from "./bookDownloadState"

export type Transfer = { format: DownloadFormat; state: BookDownloadState }
type Item = { server: Server } & (
  | { request: RequestView }
  | { sync: ReaderSync }
)
export const groups = ["Needs attention", "In progress", "Ready"] as const
type Section = (typeof groups)[number]
export type BookActivityRow = {
  id: string
  section: Section
  remote: Item[]
  book?: BookWithRelations
  transfers: Transfer[]
}

function section(item: Item): Section {
  if ("request" in item) {
    const card = getRequestCard(item.request)
    if (
      card.pick.length ||
      card.retrySync ||
      item.request.sync.status === "paused"
    )
      return "Needs attention"
    return item.request.complete ? "Ready" : "In progress"
  }
  return item.sync.status === "failed" || item.sync.status === "paused"
    ? "Needs attention"
    : "In progress"
}

/** A title may be arriving on the server and downloading to this device at once. */
export function groupBookActivity(
  items: readonly Item[],
  books: readonly BookWithRelations[],
  active: BookDownloadActivity | null,
) {
  const rows = new Map<string, BookActivityRow>()
  function rowFor(id: string, next: Section) {
    let row = rows.get(id)
    if (!row) {
      row = { id, section: next, remote: [], transfers: [] }
      rows.set(id, row)
    } else if (groups.indexOf(next) < groups.indexOf(row.section)) {
      row.section = next
    }
    return row
  }
  for (const item of items) {
    const uuid = "request" in item ? item.request.bookUuid : item.sync.bookUuid
    rowFor(
      `${item.server.uuid}:${item.server.username}:${uuid}`,
      section(item),
    ).remote.push(item)
  }
  for (const book of books) {
    for (const format of ["readaloud", "ebook", "audiobook"] as const) {
      const status = book[format]?.downloadStatus
      if (
        (!status || status === "NONE" || status === "DOWNLOADED") &&
        !(active?.bookUuid === book.uuid && active.format === format)
      )
        continue
      const state = getBookDownloadState(book, format, active)
      if (state.status === "downloaded") continue
      const needsAction =
        state.status === "failed" || state.canResume || status === "PAUSED"
      const row = rowFor(
        `${book.serverUuid}:${book.readerUsername}:${book.uuid}`,
        needsAction ? "Needs attention" : "In progress",
      )
      row.book = book
      row.transfers.push({ format, state })
    }
  }
  return Array.from(rows.values())
}
