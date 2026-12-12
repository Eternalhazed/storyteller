import { useCallback, useEffect } from "react"

import { useAppDispatch, useAppSelector } from "@/store/appState"
import { useListServersQuery } from "@/store/localApi"
import { serverApi } from "@/store/serverApi"

export function useListAllServerBooks() {
  const dispatch = useAppDispatch()
  const { data: servers } = useListServersQuery()

  const isLoading = useAppSelector((state) => {
    if (!servers?.length) return false

    return servers.some(
      (server) =>
        serverApi.endpoints.listBooks.select({ serverUuid: server.uuid })(state)
          .isLoading,
    )
  })

  const listAllServerBooks = useCallback(
    ({ forceRefetch }: { forceRefetch: boolean }) => {
      if (!servers) return

      const subscriptions = servers.map((server) =>
        dispatch(
          serverApi.endpoints.listBooks.initiate(
            { serverUuid: server.uuid },
            { forceRefetch, subscribe: !forceRefetch },
          ),
        ),
      )
      if (forceRefetch) return
      return () => {
        for (const subscription of subscriptions) subscription.unsubscribe()
      }
    },
    [dispatch, servers],
  )

  useEffect(
    () => listAllServerBooks({ forceRefetch: false }),
    [listAllServerBooks],
  )

  return {
    refetch: () => listAllServerBooks({ forceRefetch: true }),
    isLoading,
  }
}
