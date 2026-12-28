import { skipToken } from "@reduxjs/toolkit/query"
import { Link, useLocalSearchParams } from "expo-router"
import { ChevronRight } from "lucide-react-native"
import { useState } from "react"
import { Pressable, View } from "react-native"

import { RequestError, RequestPage } from "@/components/RequestPage"
import { RequestSyncRetryAction } from "@/components/RequestSummary"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Switch } from "@/components/ui/switch"
import { Text } from "@/components/ui/text"
import { useRequestConfig, useRequestServer } from "@/hooks/useBookRequests"
import { useIsFocused } from "@/hooks/useIsFocused"
import { getRequestCard } from "@/store/requestCard"
import { requestErrorMessage } from "@/store/requestErrors"
import { requestDetailHref } from "@/store/requestNavigation"
import { serverApi } from "@/store/serverApi"

export default function RequestsScreen() {
  const params = useLocalSearchParams<{ serverUuid?: string }>()
  const { serverUuid, isLoading: loadingServer } = useRequestServer(
    params.serverUuid,
  )
  const {
    config,
    configFailure,
    isFetching: fetchingConfig,
  } = useRequestConfig(serverUuid)
  const focused = useIsFocused()
  const enabled = config?.enabled === true
  const [updateConfig, { isLoading: saving }] =
    serverApi.useUpdateRequestConfigMutation()
  const [settingsError, setSettingsError] = useState<string | null>(null)

  async function saveAutoReplace(autoReplaceStalled: boolean) {
    if (!serverUuid || saving) return
    setSettingsError(null)
    try {
      await updateConfig({ serverUuid, autoReplaceStalled }).unwrap()
    } catch (cause) {
      setSettingsError(
        requestErrorMessage(
          cause,
          "Could not save request settings. Try again.",
        ),
      )
    }
  }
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

  const failure =
    configFailure ??
    (isError ? { message: "Could not load requests.", retry: refetch } : null)

  return (
    <RequestPage>
      {enabled && (
        <View className="gap-2">
          <Text variant="h3">Request settings</Text>
          <View className="flex-row items-center justify-between gap-4">
            <Text className="flex-1">
              If a download stalls, switch to an equally good version
            </Text>
            <Switch
              accessibilityLabel="If a download stalls, switch to an equally good version"
              checked={config.autoReplaceStalled === true}
              disabled={saving || fetchingConfig}
              onCheckedChange={(checked) => void saveAutoReplace(checked)}
            />
          </View>
          {settingsError && <RequestError>{settingsError}</RequestError>}
        </View>
      )}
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
      ) : requests?.length ? (
        <View className="gap-2">
          {requests.map((request) => {
            const { status, problem, title, retrySync } =
              getRequestCard(request)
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
                      {problem && <Text className="text-sm">{problem}</Text>}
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
