import AsyncStorage from "@react-native-async-storage/async-storage"

import { type BookWithRelations } from "@/database/books"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { type PassageContext } from "@/store/slices/passageSlice"

export type RecentPositionReason = "opened" | "jump" | "seek" | "remote"
export type RecentPosition = {
  locator: ReadiumLocator
  reason: RecentPositionReason
  timestamp: number
}
type Edition = Pick<PassageContext, "bookUuid" | "format">
type ReaderScope = Pick<BookWithRelations, "serverUuid" | "readerUsername">
const LIMIT = 8
const pending = new Map<string, Promise<void>>()

export function recentPositionKey(context: Edition, scope: ReaderScope) {
  // A server library without an authenticated reader never shares a key
  // with server accounts or standalone local books.
  if (scope.serverUuid && !scope.readerUsername) return null
  return `reader-positions:${JSON.stringify([scope.serverUuid, scope.readerUsername, context.bookUuid, context.format])}`
}

function locationKey({ href, locations }: ReadiumLocator) {
  return JSON.stringify([
    href,
    locations?.fragments?.[0] ??
      locations?.textStart ??
      locations?.progression ??
      locations?.position ??
      null,
  ])
}

export function appendRecentPosition(
  entries: RecentPosition[],
  entry: RecentPosition,
) {
  const key = locationKey(entry.locator)
  const duplicate = entries.find(
    (current) => locationKey(current.locator) === key,
  )
  if (duplicate && duplicate.timestamp > entry.timestamp) return entries
  return [
    entry,
    ...entries.filter((current) => locationKey(current.locator) !== key),
  ]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, LIMIT)
}

export async function loadRecentPositions(
  key: string,
): Promise<RecentPosition[]> {
  const data = await AsyncStorage.getItem(key)
  return data ? (JSON.parse(data) as RecentPosition[]) : []
}

export async function recordRecentPosition(
  context: Edition,
  locator: ReadiumLocator,
  reason: RecentPositionReason,
  timestamp = Date.now(),
  owner: ReaderScope,
): Promise<void> {
  // The account must come from the same snapshot as the saved locator.
  const key = recentPositionKey(context, owner)
  if (!key) return

  const write = (pending.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      const entries = await loadRecentPositions(key)
      // Store a coordinate, not the quotation from a selection or preview.
      const { text: _, ...coordinate } = locator
      const next = appendRecentPosition(entries, {
        locator: coordinate,
        reason,
        timestamp,
      })
      await AsyncStorage.setItem(key, JSON.stringify(next))
    })
  pending.set(key, write)
  try {
    await write
  } finally {
    if (pending.get(key) === write) pending.delete(key)
  }
}
