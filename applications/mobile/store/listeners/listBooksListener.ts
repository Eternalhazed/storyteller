import { type ReaderAccount } from "@/database/accounts"
import { serverBooksSynced } from "@/store/actions"
import { localApi } from "@/store/localApi"
import { serverApi } from "@/store/serverApi"

import { startAppListening } from "./listenerMiddleware"

startAppListening({
  matcher: serverApi.endpoints.listBooks.matchFulfilled,
  effect: (action, { dispatch }) => {
    const meta = action.meta.baseQueryMeta as
      | { readerAccount?: ReaderAccount }
      | undefined
    if (meta?.readerAccount) {
      dispatch(serverBooksSynced(meta.readerAccount))
      void dispatch(
        serverApi.endpoints.listSeriesSummaries.initiate(meta.readerAccount, {
          subscribe: false,
          forceRefetch: true,
        }),
      )
    }
    dispatch(
      localApi.util.invalidateTags([
        "Books",
        "Collections",
        "Creators",
        "Series",
        "Tags",
      ]),
    )
  },
})
