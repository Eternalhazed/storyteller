import { type UUID } from "@/uuid"

import { type ReadingSession } from "./continueReading"

export type BookDisposition = "paused" | "removed" | "restored"
export type SeriesSuggestionState = "following" | "paused" | "hidden"
type SeriesPreference = {
  state: SeriesSuggestionState
  resumeFollowing?: boolean
}

export type BookPersonalization = {
  session?: ReadingSession
  openedAt?: number
  pinnedAt?: number
  disposition?: BookDisposition
  restoredAt?: number
}

export type ReadingPersonalization = {
  books: Record<string, BookPersonalization>
  series: Record<string, SeriesPreference>
}

export const EMPTY_READING_PERSONALIZATION: ReadingPersonalization = {
  books: {},
  series: {},
}

type Reader = { uuid: string; username: string | null }

/** Stable even if the server list is reordered. Server aliases are not identity. */
export function activeAccountsKey(servers: readonly Reader[]) {
  return JSON.stringify(
    servers
      .flatMap(({ uuid, username }) =>
        username === null ? [] : [JSON.stringify([uuid, username])],
      )
      .sort(),
  )
}

export function readingProfileKey(
  servers: readonly Reader[],
  serverUuid: UUID | null,
) {
  if (serverUuid === null) return `local:${activeAccountsKey(servers)}`
  const username = servers.find(({ uuid }) => uuid === serverUuid)?.username
  return username ? `server:${JSON.stringify([serverUuid, username])}` : null
}

export function changePersonalizedBook(
  profile: ReadingPersonalization,
  bookUuid: UUID,
  change: (previous: BookPersonalization) => BookPersonalization,
): ReadingPersonalization {
  const previous = profile.books[bookUuid] ?? {}
  const next = change(previous)
  if (next === previous) return profile
  return { ...profile, books: { ...profile.books, [bookUuid]: next } }
}

/** Explicitly restoring a muted series also resumes the prior follow state. */
export function changeSeriesPreference(
  profile: ReadingPersonalization,
  seriesUuid: string,
  action: SeriesSuggestionState | "restore" | undefined,
) {
  const old = profile.series[seriesUuid]
  const series = { ...profile.series }
  if (action === "restore" && old?.resumeFollowing) {
    series[seriesUuid] = { state: "following" }
  } else if (action === undefined || action === "restore") {
    delete series[seriesUuid]
  } else {
    const resumeFollowing =
      action !== "following" &&
      (old?.state === "following" || old?.resumeFollowing)
    series[seriesUuid] = {
      state: action,
      ...(resumeFollowing ? { resumeFollowing } : {}),
    }
  }
  return { ...profile, series }
}

export function rememberBookSession(
  profile: ReadingPersonalization,
  session: ReadingSession,
  openedAt: number,
) {
  return changePersonalizedBook(profile, session.bookUuid, (previous) => {
    if ((previous.openedAt ?? 0) > openedAt) return previous
    const {
      disposition: _disposition,
      restoredAt: _restoredAt,
      ...remembered
    } = previous
    return { ...remembered, session, openedAt }
  })
}
