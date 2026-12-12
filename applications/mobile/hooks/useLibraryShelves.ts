import { XRAY_SCHEMA_VERSION } from "@storyteller/xray/view"
import { useEffect, useEffectEvent, useMemo, useState } from "react"

import { getLastListBooksResponse } from "@/database/accounts"
import type { BookWithRelations } from "@/database/books"
import {
  type LibraryFilter,
  type LibraryIndex,
  type LibraryShelf,
  libraryBooks,
} from "@/store/library"
import { readLocalBookXrayMetadata } from "@/store/persistence/xray"
import type { UUID } from "@/uuid"

import { useAccountPreference } from "./useAccountPreference"
import { useIsFocused } from "./useIsFocused"
import { useReadingPersonalization } from "./useReadingPersonalization"
import { useSeriesProgress } from "./useSeriesProgress"
import { useServerShelves } from "./useServerShelves"
import { useShortlist } from "./useShortlist"

const noShelves: LibraryShelf[] = []
export function useSavedLibraryFilters() {
  return useAccountPreference("library.shelves", noShelves)
}

const empty = { durations: new Map<UUID, number>(), xray: new Set<UUID>() }

/** Only touch file metadata or the cached catalog when an active rule needs it. */
export function useLibraryIndex(
  books: readonly BookWithRelations[],
  rules: readonly LibraryFilter[],
) {
  const { bookUuids } = useShortlist()
  const { books: personal, getSeriesState } = useReadingPersonalization(books)
  const shelves = useServerShelves()
  const progress = useSeriesProgress(
    books,
    rules.some((rule) => rule.series === "Next in series"),
  )
  const focused = useIsFocused()
  const needXray = rules.some((rule) => rule.xray)
  const needTime = rules.some(
    (rule) =>
      rule.maxHours > 0 ||
      rule.sort === "Shortest first" ||
      rule.sort === "Longest first",
  )
  const [metadata, setMetadata] = useState<{
    key: string
    durations: Map<UUID, number>
    xray: Set<UUID>
  }>()
  const [failed, setFailed] = useState(false)
  const key = useMemo(() => {
    if (!needTime && !needXray) return ""
    return JSON.stringify([
      needTime,
      needXray,
      books.map((book) => [
        book.uuid,
        book.serverUuid,
        book.readerUsername,
        book.serverUpdatedAt,
        book.ebook?.downloadStatus,
        book.readaloud?.downloadStatus,
      ]),
    ])
  }, [books, needTime, needXray])
  // Download progress replaces the array several times a second. Take one
  // snapshot per metadata key, without restarting the scan on every tick.
  const currentBooks = useEffectEvent(() => books)
  useEffect(() => {
    if (!key || !focused) return
    const books = currentBooks()
    let cancelled = false
    setFailed(false)
    async function read() {
      const durations = new Map<UUID, number>()
      const xray = new Set<UUID>()
      const accounts = new Map<UUID, string>()
      for (const book of books) {
        if (needTime && book.serverUuid && book.readerUsername)
          accounts.set(book.serverUuid, book.readerUsername)
      }
      for (const [serverUuid, username] of accounts) {
        const cached = await getLastListBooksResponse({ serverUuid, username })
        if (cancelled) return
        for (const book of cached ?? []) {
          const seconds = book.audiobook?.duration ?? book.readaloud?.duration
          if (seconds) durations.set(book.uuid, seconds)
        }
      }
      if (needXray) {
        for (let i = 0; i < books.length; i += 8) {
          if (cancelled) return
          await Promise.all(
            books.slice(i, i + 8).map(async (book) => {
              if (!book.ebook && !book.readaloud) return
              const metadata = await readLocalBookXrayMetadata(book.uuid)
              if (
                metadata?.supported &&
                metadata.schemaVersion === XRAY_SCHEMA_VERSION
              )
                xray.add(book.uuid)
            }),
          )
        }
      }
      if (!cancelled) setMetadata({ key, durations, xray })
    }
    void read().catch(() => {
      if (!cancelled) setFailed(true)
    })
    return () => {
      cancelled = true
    }
  }, [focused, key, needTime, needXray])
  const current = metadata?.key === key ? metadata : empty
  const index = useMemo<LibraryIndex>(() => {
    const next = new Set<UUID>()
    for (const series of progress) {
      const state = getSeriesState(
        series.uuid,
        series.books[0]?.serverUuid ?? null,
      )
      if (
        state === "hidden" ||
        state === "paused" ||
        (series.state === "notStarted" && state !== "following")
      )
        continue
      const book = series.catalog ? series.catalog.next?.book : series.next
      if (book) next.add(book.uuid as UUID)
    }
    return {
      next,
      personal,
      now: Date.now(),
      durations: current.durations,
      xray: current.xray,
      shortlist: new Map(bookUuids.map((uuid, order) => [uuid, order])),
      shelves: new Map(
        shelves.map((shelf) => [shelf.uuid, new Set(shelf.bookUuids)]),
      ),
    }
  }, [current, progress, personal, bookUuids, shelves, getSeriesState])
  return {
    index,
    loading: !!key && current === empty && !failed,
    failed: !!key && failed,
  }
}

export function useLibraryShelves(books: readonly BookWithRelations[]) {
  const { value: saved } = useSavedLibraryFilters()
  const { index } = useLibraryIndex(
    books,
    saved.map(({ filter }) => filter),
  )
  return useMemo(
    () =>
      saved.map(({ id, title, filter }) => ({
        id,
        title,
        books: libraryBooks(books, filter, index),
      })),
    [books, saved, index],
  )
}
