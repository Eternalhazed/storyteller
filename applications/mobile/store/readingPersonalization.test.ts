import assert from "node:assert/strict"
import { test } from "vitest"

import {
  EMPTY_READING_PERSONALIZATION,
  activeAccountsKey,
  changePersonalizedBook,
  changeSeriesPreference,
  readingProfileKey,
  rememberBookSession,
} from "./readingPersonalization"

const server = "10000000-0000-0000-0000-000000000000"
const other = "20000000-0000-0000-0000-000000000000"
const book = "30000000-0000-0000-0000-000000000000"

test("switching one account changes its reading scope but leaves other servers untouched", () => {
  const first = [
    { uuid: server, username: "a" },
    { uuid: other, username: "b" },
  ]
  const second = [
    { uuid: server, username: "c" },
    { uuid: other, username: "b" },
  ]
  assert.notEqual(
    readingProfileKey(first, server),
    readingProfileKey(second, server),
  )
  assert.equal(
    readingProfileKey(first, other),
    readingProfileKey(second, other),
  )
  assert.notEqual(
    readingProfileKey(first, null),
    readingProfileKey(second, null),
  )
  assert.equal(
    activeAccountsKey(first),
    activeAccountsKey([...first].reverse()),
  )
  assert.equal(readingProfileKey([], server), null)
})

test("restoring muted suggestions resumes a prior follow, while unfollow stays explicit", () => {
  const followed = changeSeriesPreference(
    EMPTY_READING_PERSONALIZATION,
    "s",
    "following",
  )
  const paused = changeSeriesPreference(followed, "s", "paused")
  const hidden = changeSeriesPreference(paused, "s", "hidden")
  const restored = changeSeriesPreference(hidden, "s", "restore")
  assert.equal(paused.series["s"]?.state, "paused")
  assert.equal(hidden.series["s"]?.state, "hidden")
  assert.equal(restored.series["s"]?.state, "following")
  assert.equal(
    changeSeriesPreference(restored, "s", undefined).series["s"],
    undefined,
  )
  const hiddenUnfollowed = changeSeriesPreference(
    EMPTY_READING_PERSONALIZATION,
    "s",
    "hidden",
  )
  assert.equal(
    changeSeriesPreference(hiddenUnfollowed, "s", "restore").series["s"],
    undefined,
  )
})

test("opening a set-aside book clears that disposition without losing its pin, and stale writes cannot override the mode", () => {
  const aside = changePersonalizedBook(
    EMPTY_READING_PERSONALIZATION,
    book,
    () => ({ disposition: "paused", pinnedAt: 10 }),
  )
  const listening = {
    bookUuid: book,
    mode: "listening",
    format: "readaloud",
  } as const
  const current = rememberBookSession(aside, listening, 20)
  const laterWrite = rememberBookSession(
    current,
    { bookUuid: book, mode: "reading", format: "readaloud" },
    15,
  )
  assert.deepEqual(laterWrite.books[book], {
    session: listening,
    openedAt: 20,
    pinnedAt: 10,
  })
})
