import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react"

import { type BookWithRelations } from "@/database/books"
import { useListServersQuery } from "@/store/localApi"
import {
  type BookDisposition,
  type BookPersonalization,
  EMPTY_READING_PERSONALIZATION,
  type ReadingPersonalization,
  type SeriesSuggestionState,
  changePersonalizedBook,
  changeSeriesPreference,
  readingProfileKey,
} from "@/store/readingPersonalization"
import { type UUID } from "@/uuid"

import {
  getAccountPreference,
  getAccountPreferencesSnapshot,
  loadAccountPreference,
  subscribeAccountPreferences,
  updateAccountPreference,
} from "./useAccountPreference"

function preferenceKey(profile: string) {
  return JSON.stringify(["reading", profile])
}

export function updateReadingProfile(
  profile: string,
  update: (previous: ReadingPersonalization) => ReadingPersonalization,
) {
  return updateAccountPreference(
    preferenceKey(profile),
    EMPTY_READING_PERSONALIZATION,
    update,
  )
}

type BookIdentity = Pick<BookWithRelations, "uuid" | "serverUuid">

export type ReadingPersonalizationControls = {
  books: ReadonlyMap<UUID, BookPersonalization>
  getSeriesState: (
    seriesUuid: string,
    serverUuid: UUID | null,
  ) => SeriesSuggestionState | undefined
  setBookDisposition: (
    book: BookIdentity,
    disposition: BookDisposition,
  ) => Promise<void>
  togglePin: (book: BookIdentity) => Promise<void>
  setSeriesState: (
    seriesUuid: string,
    serverUuid: UUID | null,
    state: SeriesSuggestionState | "restore" | undefined,
  ) => Promise<void>
}

export function useReadingPersonalization(
  visibleBooks: readonly BookIdentity[],
): ReadingPersonalizationControls {
  const { currentData: servers } = useListServersQuery()
  const snapshot = useSyncExternalStore(
    subscribeAccountPreferences,
    getAccountPreferencesSnapshot,
  )
  const scope = useCallback(
    (serverUuid: UUID | null) =>
      servers ? readingProfileKey(servers, serverUuid) : null,
    [servers],
  )
  const scopes = useMemo(() => {
    const result = new Set<string>()
    const local = scope(null)
    if (local) result.add(local)
    for (const server of servers ?? []) {
      const key = scope(server.uuid)
      if (key) result.add(key)
    }
    return result
  }, [scope, servers])
  useEffect(() => {
    for (const profile of scopes) loadAccountPreference(preferenceKey(profile))
  }, [scopes])

  const profiles = useMemo(() => {
    const result = new Map<string, ReadingPersonalization>()
    for (const profile of scopes) {
      result.set(
        profile,
        getAccountPreference(
          preferenceKey(profile),
          EMPTY_READING_PERSONALIZATION,
          snapshot,
        ),
      )
    }
    return result
  }, [scopes, snapshot])

  const books = useMemo(() => {
    const result = new Map<UUID, BookPersonalization>()
    for (const book of visibleBooks) {
      const profile = scope(book.serverUuid)
      const data = profile && profiles.get(profile)?.books[book.uuid]
      if (data) result.set(book.uuid, data)
    }
    return result
  }, [visibleBooks, scope, profiles])

  const getSeriesState = useCallback(
    (seriesUuid: string, serverUuid: UUID | null) => {
      const profile = scope(serverUuid)
      return profile
        ? profiles.get(profile)?.series[seriesUuid]?.state
        : undefined
    },
    [profiles, scope],
  )

  const changeBook = useCallback(
    (
      book: BookIdentity,
      update: (previous: BookPersonalization) => BookPersonalization,
    ) => {
      const profile = scope(book.serverUuid)
      if (profile === null) return Promise.reject(new Error("Reader not ready"))
      return updateReadingProfile(profile, (previous) =>
        changePersonalizedBook(previous, book.uuid, update),
      )
    },
    [scope],
  )

  const togglePin = useCallback(
    (book: BookIdentity) => {
      const now = Date.now()
      return changeBook(book, ({ pinnedAt, ...previous }) =>
        pinnedAt === undefined ? { ...previous, pinnedAt: now } : previous,
      )
    },
    [changeBook],
  )

  const setBookDisposition = useCallback(
    (book: BookIdentity, disposition: BookDisposition) => {
      const restoredAt = Date.now()
      return changeBook(book, (previous) =>
        disposition === "restored"
          ? { ...previous, disposition, restoredAt }
          : { ...previous, disposition },
      )
    },
    [changeBook],
  )

  const setSeriesState = useCallback(
    (
      seriesUuid: string,
      serverUuid: UUID | null,
      state: SeriesSuggestionState | "restore" | undefined,
    ) => {
      const profile = scope(serverUuid)
      if (profile === null) return Promise.reject(new Error("Reader not ready"))
      return updateReadingProfile(profile, (previous) =>
        changeSeriesPreference(previous, seriesUuid, state),
      )
    },
    [scope],
  )

  return {
    books,
    getSeriesState,
    setBookDisposition,
    togglePin,
    setSeriesState,
  }
}
