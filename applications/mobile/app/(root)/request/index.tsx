import { skipToken } from "@reduxjs/toolkit/query"
import { Link, useLocalSearchParams } from "expo-router"
import { ChevronRight } from "lucide-react-native"
import { Pressable, View } from "react-native"

import { RequestError, RequestPage } from "@/components/RequestPage"
import { RequestSyncRetryAction } from "@/components/RequestSummary"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { useRequestConfig, useRequestServer } from "@/hooks/useBookRequests"
import { useIsFocused } from "@/hooks/useIsFocused"
import { getRequestCard } from "@/store/requestCard"
import { requestDetailHref } from "@/store/requestNavigation"
import { serverApi } from "@/store/serverApi"

export default function RequestsScreen() {
  const params = useLocalSearchParams<{ serverUuid?: string }>()
  const { serverUuid, isLoading: loadingServer } = useRequestServer(
    params.serverUuid,
  )
  const { config, isFetching: fetchingConfig } = useRequestConfig(serverUuid)
  const focused = useIsFocused()
  const enabled = config?.enabled === true
  const {
    currentData: requests,
    isLoading,
    isError,
    refetch,
  } = serverApi.useListRequestsQuery(
    enabled && serverUuid ? { serverUuid } : skipToken,
    {
      refetchOnMountOrArgChange: true,
      pollingInterval: focused ? 15_000 : 0,
    },
  )

  return (
    <RequestPage>
      {loadingServer || (!config && fetchingConfig) || isLoading ? (
        <Text>Loading…</Text>
      ) : !serverUuid || !enabled ? (
        <Text>Book requests aren’t available on this server.</Text>
      ) : isError ? (
        <View className="items-start gap-2">
          <RequestError>Could not load requests.</RequestError>
          <Button variant="outline" onPress={() => refetch()}>
            <Text>Try again</Text>
          </Button>
        </View>
      ) : requests?.length ? (
        <View className="gap-2">
          {requests.map((request) => {
            const { status, title, retrySync } = getRequestCard(request)
            return (
              <View
                key={request.uuid}
                className="border-border bg-card rounded-lg border"
              >
                <Link
                  href={requestDetailHref(serverUuid, request.uuid)}
                  asChild
                >
                  <Pressable
                    accessibilityRole="link"
                    className="active:bg-accent flex-row items-center gap-3 rounded-lg p-4"
                  >
                    <View className="flex-1 gap-1">
                      <Text className="font-semibold">{title}</Text>
                      <Text className="text-muted-foreground text-sm">
                        {status}
                      </Text>
                    </View>
                    <Icon
                      as={ChevronRight}
                      size={18}
                      className="text-muted-foreground"
                    />
                  </Pressable>
                </Link>
                <RequestSyncRetryAction
                  serverUuid={serverUuid}
                  requestUuid={request.uuid}
                  canRetry={retrySync}
                />
              </View>
            )
          })}
        </View>
      ) : (
        <Text>No book requests yet.</Text>
      )}
    </RequestPage>
  )
}
