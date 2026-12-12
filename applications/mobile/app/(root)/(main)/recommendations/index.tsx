import { Link, useLocalSearchParams, useRouter } from "expo-router"
import { useState } from "react"
import { View } from "react-native"

import { DictationButton, DictationStatus } from "@/components/Dictation"
import { PickCard, RoundProgress } from "@/components/RecommendationCards"
import { RequestError, RequestPage } from "@/components/RequestPage"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Text } from "@/components/ui/text"
import { useRequestServer } from "@/hooks/useBookRequests"
import { useHelperDictation } from "@/hooks/useHelperDictation"
import { useIsFocused } from "@/hooks/useIsFocused"
import {
  useEnabledRecommendationServers,
  useRecommendationConfig,
  useRecommendationFeed,
} from "@/hooks/useRecommendations"
import { withDictation } from "@/store/helperTranscript"
import { requestErrorCode, requestErrorStatus } from "@/store/requestErrors"
import { serverApi } from "@/store/serverApi"
import { type UUID } from "@/uuid"

/** Longest message the Reading helper takes, as its own box does. */
const ASK_LENGTH = 1000

function Recommendations({
  serverUuid,
  requestsEnabled,
  speechEnabled,
  configOffline,
}: {
  serverUuid: UUID
  requestsEnabled: boolean
  speechEnabled: boolean
  configOffline: boolean
}) {
  const router = useRouter()
  const focused = useIsFocused()
  const query = useRecommendationFeed(serverUuid, focused)
  const [start, { isLoading: refreshing }] =
    serverApi.useStartRecommendationRoundMutation()
  const [askText, setAskText] = useState("")
  const [savedOpen, setSavedOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const data = query.feed
  const offline = configOffline || query.isError
  const dictation = useHelperDictation(serverUuid, (said) => {
    setAskText((draft) => withDictation(draft, said, ASK_LENGTH))
  })
  const dictating = dictation.phase !== "idle"

  function ask() {
    if (offline || dictating) return
    const text = askText.trim()
    router.push({
      pathname: "/ask",
      params: text ? { serverUuid, text, submit: "true" } : { serverUuid },
    })
    setAskText("")
    dictation.clearError()
  }

  async function refresh() {
    setError(null)
    try {
      await start({ serverUuid, refresh: true }).unwrap()
    } catch (cause) {
      setError(
        requestErrorStatus(cause) === 429 ||
          requestErrorCode(cause) === "budget"
          ? "This month’s picks budget is used up. Refresh comes back next month; asking still works."
          : "Could not refresh your picks. Try again.",
      )
    }
  }

  const roundStatus = data ? (data.running ?? data.failed) : null
  return (
    <>
      <View className="gap-2">
        <DictationStatus dictation={dictation} />
        <View className="flex-row items-end gap-2">
          <Input
            className="max-h-28 min-w-0 flex-1"
            accessibilityLabel="Ask the reading helper for a book, or say what you’re after"
            placeholder="Ask the reading helper…"
            value={askText}
            onChangeText={setAskText}
            maxLength={ASK_LENGTH}
            editable={!dictating}
            multiline
            returnKeyType="go"
            submitBehavior="submit"
            onSubmitEditing={ask}
          />
          {(speechEnabled || dictating) && (
            <DictationButton dictation={dictation} disabled={offline} />
          )}
          <Button
            className="h-11"
            disabled={offline || dictating}
            onPress={ask}
          >
            <Text numberOfLines={1}>Ask</Text>
          </Button>
        </View>
      </View>
      <Link
        href={{
          pathname: "/recommendations/preferences",
          params: { serverUuid },
        }}
        asChild
      >
        <Button variant="outline" className="self-start" disabled={offline}>
          <Text numberOfLines={1}>Preferences</Text>
        </Button>
      </Link>
      {roundStatus && <RoundProgress round={roundStatus} />}
      {data ? (
        <>
          {offline && (
            <Text className="text-muted-foreground">
              Server unavailable — showing your last picks.
            </Text>
          )}
          {data.budgetPaused && (
            <Text className="text-muted-foreground">
              This month’s picks budget is used up. Weekly picks and Refresh
              come back next month; asking still works.
            </Text>
          )}
          {data.coldStart &&
            !data.running &&
            !data.sections.some((section) => section.picks.length) &&
            !offline && (
              <View className="gap-2">
                <Text variant="h3">Find your next book</Text>
                <Text>
                  Ask above for a title, a similar book or the mood you’re in.
                  Set your usual tastes in Preferences.
                </Text>
                <Text className="text-muted-foreground">
                  For picks based on what you’ve read, import your reading
                  history in Storyteller on the web.
                </Text>
              </View>
            )}
          {data.sections.map(
            ({ section, title, picks }) =>
              picks.length > 0 && (
                <View key={section} className="gap-2">
                  <Text variant="h3">
                    {section === "finished" && picks[0]?.anchorTitle
                      ? `Because you finished ${picks[0].anchorTitle}`
                      : title}
                  </Text>
                  {picks.map((pick) => (
                    <PickCard
                      key={pick.uuid}
                      pick={pick}
                      serverUuid={serverUuid}
                      requestsEnabled={requestsEnabled}
                      offline={offline}
                    />
                  ))}
                </View>
              ),
          )}
          {data.saved.length > 0 && (
            <View className="gap-2">
              <Button
                variant="outline"
                className="self-start"
                accessibilityState={{ expanded: savedOpen }}
                onPress={() => setSavedOpen(!savedOpen)}
              >
                <Text>
                  Saved ({data.saved.length}){savedOpen ? " −" : " +"}
                </Text>
              </Button>
              {savedOpen &&
                data.saved.map((pick) => (
                  <PickCard
                    key={pick.uuid}
                    pick={pick}
                    serverUuid={serverUuid}
                    requestsEnabled={requestsEnabled}
                    offline={offline}
                  />
                ))}
            </View>
          )}
          <Link
            href={{
              pathname: "/recommendations/history",
              params: { serverUuid },
            }}
            asChild
          >
            <Button variant="outline" className="self-start">
              <Text>Earlier picks</Text>
            </Button>
          </Link>
          <Button
            variant="outline"
            className="self-start"
            disabled={
              offline || refreshing || !!data.running || data.budgetPaused
            }
            onPress={refresh}
          >
            <Text>{refreshing ? "Refreshing…" : "Refresh picks"}</Text>
          </Button>
          {error && <RequestError>{error}</RequestError>}
        </>
      ) : query.isError ? (
        <View className="items-start gap-2">
          <RequestError>Could not load your recommendations.</RequestError>
          <Button variant="outline" onPress={() => query.refetch()}>
            <Text>Try again</Text>
          </Button>
        </View>
      ) : (
        <Text>Loading picks…</Text>
      )}
    </>
  )
}

export default function RecommendationsScreen() {
  const { serverUuid: requestedServer } = useLocalSearchParams<{
    serverUuid?: string
  }>()
  const [enabled] = useEnabledRecommendationServers(useIsFocused())
  const { serverUuid, isLoading } = useRequestServer(
    requestedServer ?? enabled?.uuid,
  )
  const query = useRecommendationConfig(serverUuid)
  return (
    <RequestPage root>
      {serverUuid && query.config?.enabled ? (
        <Recommendations
          key={serverUuid}
          serverUuid={serverUuid}
          requestsEnabled={query.config.requestsEnabled}
          speechEnabled={query.config.speechEnabled}
          configOffline={query.isError}
        />
      ) : isLoading || query.isLoading ? (
        <Text>Loading…</Text>
      ) : query.isError ? (
        <View className="items-start gap-3">
          <RequestError>Couldn’t reach your library.</RequestError>
          <Button variant="outline" onPress={() => query.refetch()}>
            <Text>Try again</Text>
          </Button>
        </View>
      ) : !serverUuid ? (
        <Link href="/server" asChild>
          <Button variant="outline">
            <Text>Connect a library for recommendations</Text>
          </Button>
        </Link>
      ) : (
        <Text>Recommendations aren’t available on this account.</Text>
      )}
    </RequestPage>
  )
}
