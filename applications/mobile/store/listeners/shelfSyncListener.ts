import { isAnyOf } from "@reduxjs/toolkit"

import type { ReaderAccount } from "@/database/accounts"
import { getBook } from "@/database/books"
import { getPreference } from "@/database/preferences"
import {
  type Shelf,
  acknowledgeShelfPush,
  applyShelfPull,
  bindShelfToRemote,
  getShelf,
  getShelves,
  prepareShelfPush,
} from "@/database/shelves"
import { getStatus } from "@/database/statuses"
import { logger } from "@/logger"
import { serverBooksSynced } from "@/store/actions"
import { type AppDispatch } from "@/store/appState"
import { localApi } from "@/store/localApi"
import { type ServerShelf, serverApi } from "@/store/serverApi"
import {
  getShortlists,
  isShortlistShelf,
  shouldRemoveFromShortlist,
} from "@/store/shortlist"
import { randomUUID } from "@/uuid"

import { startAppListening } from "./listenerMiddleware"

function cachedShelf(
  remote: ServerShelf,
  { serverUuid, username }: ReaderAccount,
  position: number,
): Shelf {
  const bookUuids = [...remote.books]
    .sort((a, b) => a.position - b.position)
    .map((book) => book.bookUuid)
  return {
    uuid: randomUUID(),
    remoteUuid: remote.uuid,
    serverUuid,
    username,
    name: remote.name,
    kind:
      remote.filter !== null || remote.filterIssues?.length
        ? "smart"
        : "manual",
    position,
    bookUuids,
    syncedBookUuids: bookUuids,
    dirty: "false",
    createdAt: remote.createdAt,
    updatedAt: remote.updatedAt,
  }
}

async function syncServerShelves(
  account: ReaderAccount,
  dispatch: AppDispatch,
) {
  const { serverUuid, username } = account
  // Fetch before creating, including after a failed POST whose response may
  // have been lost. Only the oldest manual Shortlist is ever adopted.
  const remoteShelves = [
    ...(await dispatch(
      serverApi.endpoints.listShelves.initiate(account, {
        subscribe: false,
        forceRefetch: true,
      }),
    ).unwrap()),
  ]

  for (const dirty of (
    await getShelves(serverUuid, undefined, username)
  ).filter((shelf) => shelf.dirty === "true")) {
    try {
      let snapshot = await getShelf(dirty.uuid)
      if (!snapshot || snapshot.dirty !== "true") continue
      const remoteUuid = snapshot.remoteUuid
      let remoteIndex = remoteShelves.findIndex(
        (remote) => remote.uuid === remoteUuid,
      )

      if (isShortlistShelf(snapshot)) {
        const existing = getShortlists(
          remoteShelves.map((remote, index) =>
            cachedShelf(remote, account, index),
          ),
        )[0]
        if (existing) {
          if (snapshot.remoteUuid !== existing.remoteUuid) {
            snapshot = await bindShelfToRemote(snapshot.uuid, existing)
            if (!snapshot) continue
          }
          remoteIndex = remoteShelves.findIndex(
            (remote) => remote.uuid === existing.remoteUuid,
          )
        } else {
          // A renamed/deleted shelf is no longer the account's Shortlist.
          remoteIndex = -1
        }
      }

      const remoteBookUuids =
        remoteIndex === -1
          ? null
          : cachedShelf(remoteShelves[remoteIndex]!, account, remoteIndex)
              .bookUuids
      const prepared = await prepareShelfPush(snapshot.uuid, remoteBookUuids)
      if (!prepared) continue
      snapshot = prepared.snapshot

      let saved: ServerShelf
      if (remoteIndex === -1) {
        saved = await dispatch(
          serverApi.endpoints.createShelf.initiate(
            { ...account, name: snapshot.name, books: prepared.bookUuids },
            { track: false },
          ),
        ).unwrap()
        remoteIndex = remoteShelves.length
        remoteShelves.push(saved)
      } else {
        saved = await dispatch(
          serverApi.endpoints.updateShelfBooks.initiate(
            {
              ...account,
              shelfUuid: remoteShelves[remoteIndex]!.uuid,
              books: prepared.bookUuids,
            },
            { track: false },
          ),
        ).unwrap()
        remoteShelves[remoteIndex] = saved
      }
      await acknowledgeShelfPush(
        snapshot,
        cachedShelf(saved, account, remoteIndex),
      )
    } catch (error) {
      logger.warn(`Could not push shelf ${dirty.uuid} for ${serverUuid}`, error)
    }
  }

  const cached = new Map(
    (await getShelves(serverUuid, undefined, username)).map((shelf) => [
      shelf.remoteUuid,
      shelf,
    ]),
  )
  const pulled = await Promise.all(
    remoteShelves.map(async (remote, index) => {
      const shelf = cachedShelf(remote, account, index)
      if (shelf.kind === "smart") {
        const previous = cached.get(remote.uuid)
        shelf.bookUuids = previous?.bookUuids ?? []
        shelf.syncedBookUuids = previous?.syncedBookUuids ?? []
        if (remote.filterIssues?.length) {
          logger.warn(
            `Skipping invalid smart shelf ${remote.uuid} for ${serverUuid}`,
            remote.filterIssues,
          )
          return shelf
        }
        try {
          const books = await dispatch(
            serverApi.endpoints.getShelfBooks.initiate(
              { ...account, shelfUuid: remote.uuid, limit: 50 },
              { subscribe: false, forceRefetch: true },
            ),
          ).unwrap()
          shelf.bookUuids = books.slice(0, 50).map((book) => book.uuid)
          shelf.syncedBookUuids = shelf.bookUuids
        } catch (error) {
          logger.warn(
            `Keeping cached smart shelf ${remote.uuid} for ${serverUuid}`,
            error,
          )
        }
      }
      return shelf
    }),
  )
  // Re-read in the transaction: an edit made during the requests stays dirty
  // and cannot be overwritten by this older server snapshot.
  await applyShelfPull(account, pulled)
}

// Serialize per account, including first-use POSTs. An edit made while syncing
// queues one more pass; a failed pass leaves dirty rows for the next refresh.
const syncing = new Map<string, { again: boolean }>()

async function requestShelfSync(account: ReaderAccount, dispatch: AppDispatch) {
  const key = JSON.stringify([account.serverUuid, account.username])
  const running = syncing.get(key)
  if (running) {
    running.again = true
    return
  }
  const run = { again: false }
  syncing.set(key, run)
  try {
    do {
      run.again = false
      try {
        await syncServerShelves(account, dispatch)
      } catch (error) {
        logger.warn(`Keeping cached shelves for ${account.serverUuid}`, error)
      }
      dispatch(localApi.util.invalidateTags(["Shelves"]))
    } while (run.again)
  } finally {
    syncing.delete(key)
  }
}

startAppListening({
  matcher: isAnyOf(
    serverBooksSynced,
    localApi.endpoints.updateShortlist.matchFulfilled,
  ),
  effect: async (action, { dispatch }) => {
    // Wait for successful metadata persistence before pulling shelves, so the
    // push path can prune against the refreshed account's local book rows.
    if (serverBooksSynced.match(action)) {
      await requestShelfSync(action.payload, dispatch)
    } else if (
      localApi.endpoints.updateShortlist.matchFulfilled(action) &&
      action.payload?.dirty === "true"
    ) {
      await requestShelfSync(action.payload, dispatch)
    }
  },
})

startAppListening({
  matcher: localApi.endpoints.updateStatus.matchFulfilled,
  effect: async (action, { dispatch }) => {
    const { bookUuid, statusUuid } = action.meta.arg.originalArgs
    const status = await getStatus(statusUuid)
    if (status.name !== "Reading" && status.name !== "Read") return
    const preference = await getPreference("shortlist")
    if (!shouldRemoveFromShortlist(status.name, preference.removeWhen)) return
    const book = await getBook(bookUuid)
    if (!book?.serverUuid) return
    await dispatch(
      localApi.endpoints.updateShortlist.initiate(
        { bookUuid, serverUuid: book.serverUuid, change: "remove" },
        { track: false },
      ),
    ).unwrap()
  },
})

startAppListening({
  matcher: localApi.endpoints.deleteServer.matchFulfilled,
  effect: (_action, { dispatch }) => {
    // SQLite cascades the rows; subscribed Home/Shortlist views must drop them.
    dispatch(localApi.util.invalidateTags(["Shelves"]))
  },
})
