import * as SecureStore from "expo-secure-store"

import { type Token } from "@/apiModels"
import { activateReaderAccount } from "@/database/accounts"
import { getBook } from "@/database/books"
import { createServer, getServer, getServerByUrl } from "@/database/servers"
import { Storyteller } from "@/modules/readium"
import { registerForPush } from "@/pushNotifications"
import type { AppDispatch } from "@/store/appState"
import { localApi } from "@/store/localApi"
import { serverApi } from "@/store/serverApi"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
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
    const current = await getServer(uuid)
    if (current.username && current.username !== username) {
      await dispatch(async (dispatch, getState) => {
        const bookUuid = getState().bookshelf.currentlyPlayingBookUuid
        if (bookUuid && (await getBook(bookUuid))?.serverUuid === uuid) {
          dispatch(bookshelfSlice.actions.bookDeleted({ bookUuid }))
          await Storyteller.pause()
          await Storyteller.unload()
        }
      })
    }
    await SecureStore.setItemAsync(
      `server.${uuid}.token`,
      sessionToken.access_token,
      { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK },
    )
    const changed = await activateReaderAccount({ serverUuid: uuid, username })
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
