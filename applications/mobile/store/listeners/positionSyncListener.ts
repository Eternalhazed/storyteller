import { AppState } from "react-native"

import { withServerSession } from "@/auth/serverSession"
import { getDownloadedPositions } from "@/database/positions"
import { getDirtyStatuses, setBookStatusClean } from "@/database/statuses"
import { getServer } from "@/database/servers"
import { logger } from "@/logger"
import { areLocatorsEqual } from "@/modules/readium"
import { serverPositionUpdated } from "@/store/actions"
import { type AppDispatch } from "@/store/appState"
import { localApi } from "@/store/localApi"
import { serverApi } from "@/store/serverApi"

import { startAppListening } from "./listenerMiddleware"

// Sending an unchanged position only asks whether another device is further
// along, and the server opens the book to answer. Every few seconds for every
// downloaded book is far too often for that.
const UNCHANGED_INTERVAL_MS = 60_000
const sentPositions = new Map<string, { timestamp: number; at: number }>()

export async function syncPositions(dispatch: AppDispatch) {
  logger.debug("Syncing positions with server")

  const positions = await getDownloadedPositions()

  for (const position of positions) {
    const { bookUuid, timestamp, locator, serverUuid, username } = position

    const key = `${serverUuid} ${username} ${bookUuid}`
    const sent = sentPositions.get(key)
    if (
      sent?.timestamp === timestamp &&
      Date.now() - sent.at < UNCHANGED_INTERVAL_MS
    ) {
      continue
    }

    try {
      logger.debug(`Calling updatePosition`)
      logger.debug({ bookUuid, timestamp, locator })

      await dispatch(
        serverApi.endpoints.updatePosition.initiate(
          { bookUuid, serverUuid: serverUuid!, username, timestamp, locator },
          { track: false },
        ),
      ).unwrap()

      sentPositions.set(key, { timestamp, at: Date.now() })
      logger.debug("Wrote position to server")
    } catch (e) {
      if (
        typeof e === "object" &&
        e !== null &&
        "status" in e &&
        e.status === 409
      ) {
        try {
          logger.debug(
            "Position conflict, attempting to sync newer position from server",
          )
          const { locator: serverLocator, timestamp: serverTimestamp } =
            await dispatch(
              serverApi.endpoints.getPosition.initiate(
                {
                  bookUuid,
                  serverUuid: serverUuid!,
                  username,
                },
                { forceRefetch: true, subscribe: false },
              ),
            ).unwrap()

          if (
            timestamp !== serverTimestamp ||
            !areLocatorsEqual(locator, serverLocator)
          ) {
            logger.debug(
              "Server position is different from local position, updating local position",
            )
            await withServerSession(serverUuid!, async () => {
              if ((await getServer(serverUuid!)).username !== username) return
              dispatch(
                serverPositionUpdated({
                  bookUuid,
                  locator: serverLocator,
                  timestamp: serverTimestamp,
                  username,
                }),
              )
            })
          } else {
            sentPositions.set(key, { timestamp, at: Date.now() })
            logger.debug("Ignoring server update, equal to local position")
            logger.debug(serverLocator)
          }
        } catch (getError) {
          logger.debug(`Failed to get new position`)
          logger.debug(getError)
          // Ignore any errors here; we'll retry again at the next interval anyway
        }
      } else {
        logger.debug(`Failed to call updatePosition`)
        logger.debug(e)
      }
    }
  }

  const statuses = await getDirtyStatuses()

  for (const status of statuses) {
    const { bookUuid, serverUuid, username } = status

    try {
      const serverStatuses = await dispatch(
        serverApi.endpoints.listStatuses.initiate(
          { serverUuid: serverUuid!, username },
          { forceRefetch: false, subscribe: false },
        ),
      ).unwrap()

      const serverStatus = serverStatuses.find((s) => status.name === s.name)
      if (!serverStatus) continue

      await dispatch(
        serverApi.endpoints.updateStatus.initiate(
          {
            bookUuid,
            serverUuid: serverUuid!,
            username,
            statusUuid: serverStatus.uuid,
          },
          { track: false },
        ),
      ).unwrap()

      await setBookStatusClean(bookUuid, username, status.uuid)
    } catch (e) {
      logger.debug(`Failed to call updateStatus`)
      logger.debug(e)
    }
  }
}

startAppListening({
  // The first store action can precede creation of the position tables.
  matcher: localApi.endpoints.getGlobalPreferences.matchFulfilled,
  effect: async (_, listenerApi) => {
    listenerApi.unsubscribe()

    const { result } = listenerApi.fork(async (forkApi) => {
      // eslint-disable-next-line no-constant-condition
      while (true) {
        if (AppState.currentState === "active") {
          await syncPositions(listenerApi.dispatch)
        } else {
          // Coming back may mean another device was read meanwhile.
          sentPositions.clear()
        }

        await forkApi.delay(3_000)
      }
    })

    await result
  },
})

startAppListening({
  matcher: localApi.endpoints.updateStatus.matchFulfilled,
  effect: async (_, listenerApi) => {
    await syncPositions(listenerApi.dispatch)
  },
})
