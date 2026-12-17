import { rename, rm, stat } from "node:fs/promises"
import { join } from "node:path"

import { AsyncMutex } from "@esfx/async-mutex"

import { DATA_DIR } from "@/directories"
import { logger } from "@/logging"
import type { UUID } from "@/uuid"

export const BOOK_MAPS_DIR = join(DATA_DIR, "book-maps")

// Next can load the scanner, queue and HTTP routes from different bundles.
declare global {
  var bookMapStorage:
    | {
        lock: AsyncMutex
        pending: Map<UUID, Promise<void>>
        enqueue?: (uuid: UUID) => Promise<void>
      }
    | undefined
}

export const mapStorage: NonNullable<typeof globalThis.bookMapStorage> =
  (globalThis.bookMapStorage ??= { lock: new AsyncMutex(), pending: new Map() })

export function isMissing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

/** Invalidate pending work too, so deleted or replaced editions cannot reappear. */
export async function removeBookMaps(uuid: UUID) {
  await mapStorage.lock.lock()
  try {
    mapStorage.pending.delete(uuid)
    await rm(join(BOOK_MAPS_DIR, uuid), { recursive: true, force: true })
  } catch (err) {
    logger.warn({ msg: "Could not remove book maps", uuid, err })
  } finally {
    mapStorage.lock.unlock()
  }
}

export async function mergeBookMaps(source: UUID, target: UUID) {
  await mapStorage.lock.lock()
  try {
    mapStorage.pending.delete(source)
    const from = join(BOOK_MAPS_DIR, source)
    const to = join(BOOK_MAPS_DIR, target)
    try {
      await stat(join(to, "maps.json"))
      await rm(from, { recursive: true, force: true })
    } catch (err) {
      if (!isMissing(err)) throw err
      await rename(from, to)
    }
  } catch (err) {
    if (!isMissing(err))
      logger.warn({ msg: "Could not merge book maps", source, target, err })
  } finally {
    mapStorage.lock.unlock()
  }
}
