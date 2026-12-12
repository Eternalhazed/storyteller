import * as SecureStore from "expo-secure-store"

import { type Token } from "@/apiModels"
import { activateReaderAccount } from "@/database/accounts"
import { getBook } from "@/database/books"
import { createServer, getServer, getServerByUrl } from "@/database/servers"
import { registerForPush } from "@/pushNotifications"
import type { AppDispatch } from "@/store/appState"
import { runBookOperation } from "@/store/bookOperations"
import { stopBookPlayback } from "@/store/bookPlayback"
import { localApi } from "@/store/localApi"
import { serverApi } from "@/store/serverApi"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { holdsPlayerPosition } from "@/store/slices/passageSlice"
import { type UUID, randomUUID } from "@/uuid"

import { withServerSession } from "./serverSession"

type Props = {
  serverUrl: string
  sessionToken: Token
  username: string
  serverUuid?: UUID
  dispatch: AppDispatch
}

export async function saveServerSession({
  serverUrl,
  sessionToken,
  username,
  serverUuid,
  dispatch,
}: Props) {
  let uuid!: UUID
  if (!serverUuid) {
    const existingServer = await getServerByUrl(serverUrl)
    uuid =
      existingServer?.uuid ??
      (
        await createServer({
          uuid: randomUUID(),
          baseUrl: serverUrl,
        })
      ).uuid
  } else {
    uuid = serverUuid
  }

  await withServerSession(uuid, async () => {
    await dispatch((dispatch, getState) => {
      const requestedState = getState()
      return runBookOperation(async () => {
        const current = await getServer(uuid)
        const switchingReader =
          current.username && current.username !== username
        const state = getState()
        const playbackState =
          state.bookshelf.bookOpen?.phase === "ready" ? state : requestedState
        const open = playbackState.bookshelf.bookOpen
        if (
          switchingReader &&
          open?.phase === "ready" &&
          (await getBook(open.bookUuid))?.serverUuid === uuid
        ) {
          const nav = playbackState.passage.navigation
          const preview =
            nav?.context.bookUuid === open.bookUuid && holdsPlayerPosition(nav)
          await stopBookPlayback(
            dispatch,
            localApi.endpoints.updatePosition,
            preview ? undefined : open,
            true,
          )
          dispatch(
            bookshelfSlice.actions.bookDeleted({
              bookUuid: open.bookUuid,
              error:
                "The reader account changed. Open the book again to continue.",
            }),
          )
        }
        if (switchingReader) {
          const pending = getState().bookshelf.bookOpen
          if (
            pending?.phase === "opening" &&
            (await getBook(pending.bookUuid))?.serverUuid === uuid
          ) {
            dispatch(
              bookshelfSlice.actions.bookDeleted({
                bookUuid: pending.bookUuid,
                error:
                  "The reader account changed. Open the book again to continue.",
              }),
            )
          }
        }
        await SecureStore.setItemAsync(
          `server.${uuid}.token`,
          sessionToken.access_token,
          { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK },
        )
        const changed = await activateReaderAccount({
          serverUuid: uuid,
          username,
        })
        if (changed && current.username) {
          dispatch(serverApi.util.resetApiState())
          dispatch(localApi.util.resetApiState())
        } else {
          dispatch(
            localApi.util.invalidateTags([
              "Servers",
              "ServerAccessTokens",
              "Books",
            ]),
          )
        }
      })
    })
  })

  void dispatch(
    serverApi.endpoints.listBooks.initiate(
      { serverUuid: uuid },
      { subscribe: false, forceRefetch: true },
    ),
  )

  // Signing in, or switching accounts, moves this install's notifications
  // to the account now signed in.
  void registerForPush({ uuid, baseUrl: serverUrl })

  return uuid
}
