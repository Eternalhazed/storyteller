import { beforeEach, expect, test, vi } from "vitest"

import { type UUID } from "@/uuid"

import {
  loadRecentPositions,
  recentPositionKey,
  recordRecentPosition,
} from "./recentPositions"

const storage = vi.hoisted(() => new Map<string, string>())
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      storage.set(key, value)
    },
  },
}))

const edition = {
  bookUuid: "e80a3778-5a7b-470e-bca9-2f74d3d3bc28" as UUID,
  format: "ebook",
} as const
const owner = {
  serverUuid: "e12a10cf-aa6c-4e93-8611-3c6a91db2d3f" as UUID,
  readerUsername: "first:reader",
}
function position(offset: number) {
  return {
    href: "spine.xhtml",
    type: "application/xhtml+xml",
    locations: { textStart: offset },
  }
}
beforeEach(() => storage.clear())

test("the same book and position from another reader or format do not appear in history", async () => {
  const another = { ...owner, readerUsername: "second" }
  const readaloud = { ...edition, format: "readaloud" } as const
  await Promise.all([
    recordRecentPosition(edition, position(19), "opened", 10, owner),
    recordRecentPosition(edition, position(31), "seek", 11, another),
    recordRecentPosition(readaloud, position(38), "jump", 12, owner),
    recordRecentPosition(edition, position(42), "opened", 13, {
      ...owner,
      readerUsername: "",
    }),
  ])
  expect(storage.size).toBe(3)
  expect(await loadRecentPositions(recentPositionKey(edition, owner)!)).toEqual(
    [{ locator: position(19), reason: "opened", timestamp: 10 }],
  )
  expect(
    await loadRecentPositions(recentPositionKey(edition, another)!),
  ).toEqual([{ locator: position(31), reason: "seek", timestamp: 11 }])
  expect(
    await loadRecentPositions(recentPositionKey(readaloud, owner)!),
  ).toEqual([{ locator: position(38), reason: "jump", timestamp: 12 }])
})

test("overlapping writes keep only eight distinct recent coordinates, without quotations", async () => {
  await Promise.all(
    Array.from({ length: 10 }, (_, offset) =>
      recordRecentPosition(
        edition,
        { ...position(offset), text: { highlight: "private selection" } },
        "seek",
        offset,
        owner,
      ),
    ),
  )
  await recordRecentPosition(edition, position(5), "opened", 12, owner)
  await recordRecentPosition(edition, position(5), "remote", 3, owner)
  const entries = await loadRecentPositions(recentPositionKey(edition, owner)!)
  expect(entries).toHaveLength(8)
  expect(entries[0]).toEqual({
    locator: position(5),
    reason: "opened",
    timestamp: 12,
  })
  expect(entries.map(({ locator }) => locator.locations?.textStart)).toEqual([
    5, 9, 8, 7, 6, 4, 3, 2,
  ])
  expect(entries.every(({ locator }) => locator.text === undefined)).toBe(true)
})
