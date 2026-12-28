import { skipToken } from "@reduxjs/toolkit/query"
import { useLocalSearchParams } from "expo-router"
import { useCallback, useRef } from "react"
import { View } from "react-native"

import {
  OtherRequestAccount,
  RequestError,
  RequestPage,
} from "@/components/RequestPage"
import { RequestSummary } from "@/components/RequestSummary"
import { Button } from "@/components/ui/button"
import { Text } from "@/components/ui/text"
import { useRequestConfig, useRequestServer } from "@/hooks/useBookRequests"
import { useIsFocused } from "@/hooks/useIsFocused"
import { requestErrorStatus } from "@/store/requestErrors"
import { parseRequestUuid } from "@/store/requestNavigation"
import { serverApi } from "@/store/serverApi"

export default function RequestDetailScreen() {
  const params = useLocalSearchParams<{
    uuid: string
    serverUuid?: string
    open?: string
  }>()
  const requestUuid = parseRequestUuid(params.uuid)
  const { serverUuid, isLoading: loadingServer } = useRequestServer(
    params.serverUuid,
  )
  const {
    config,
    configFailure,
    isFetching: fetchingConfig,
  } = useRequestConfig(serverUuid)
  const enabled = config?.enabled === true
  const focused = useIsFocused()
  const {
    currentData: request,
    isLoading,
    isFetching,
    isError,
    error,
    refetch,
  } = serverApi.useGetRequestQuery(
    enabled && serverUuid && requestUuid
      ? { serverUuid, requestUuid }
      : skipToken,
    { pollingInterval: focused ? 15_000 : 0, refetchOnMountOrArgChange: true },
  )
  const opened = useRef<string | null>(null)
  const claimAutomaticOpen = useCallback(() => {
    if (
      params.open !== "true" ||
      !focused ||
      isFetching ||
      !request ||
      !serverUuid
    )
      return false
    const key = `${serverUuid}:${request.uuid}`
    if (opened.current === key) return false
    opened.current = key
    return true
  }, [params.open, focused, isFetching, request, serverUuid])

  if (!configFailure && requestErrorStatus(error) === 403)
    return <OtherRequestAccount />
  const missing = !requestUuid || requestErrorStatus(error) === 404
  const failure =
    configFailure ??
    (isError && !request && !missing
      ? { message: "Could not load this request.", retry: refetch }
      : null)

  return (
    <RequestPage>
      {loadingServer || (!config && fetchingConfig) || isLoading ? (
        <Text>Loading…</Text>
      ) : failure ? (
        <View className="items-start gap-2">
          <RequestError>{failure.message}</RequestError>
          <Button variant="outline" onPress={() => failure.retry()}>
            <Text>Try again</Text>
          </Button>
        </View>
      ) : !serverUuid || !enabled ? (
        <Text>Book requests aren’t available on this server.</Text>
      ) : missing ? (
        <Text>Request not found.</Text>
      ) : (
        request && (
          <>
            <RequestSummary
              key={`${serverUuid}:${request.uuid}`}
              request={request}
              serverUuid={serverUuid}
              claimAutomaticOpen={claimAutomaticOpen}
            />
            <Text variant="h3">History</Text>
            {request.events.length ? (
              <View className="gap-3">
                {request.events.map(({ kind, message, createdAt }, index) => (
                  <View
                    key={`${createdAt}:${kind}:${index}`}
                    className="border-border gap-1 border-b pb-3"
                  >
                    <Text>{message}</Text>
                    <Text className="text-muted-foreground text-sm">
                      {new Date(createdAt).toLocaleString()}
                    </Text>
                  </View>
                ))}
              </View>
            ) : (
              <Text className="text-muted-foreground">No events yet.</Text>
            )}
          </>
        )
      )}
    </RequestPage>
  )
}
