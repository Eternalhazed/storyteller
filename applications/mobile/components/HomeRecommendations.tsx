import { Link } from "expo-router"
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native"

import { useColorTheme } from "@/hooks/useColorTheme"
import { useRecommendationFeed } from "@/hooks/useRecommendations"
import { recommendationsHref, stageLabel } from "@/store/recommendations"
import { type UUID } from "@/uuid"

import { PickCard } from "./RecommendationCards"
import { Text } from "./ui/text"

export function HomeRecommendations({
  serverUuid,
  serverName,
  focused,
}: {
  serverUuid: UUID
  serverName?: string | undefined
  focused: boolean
}) {
  const { feed } = useRecommendationFeed(serverUuid, focused)
  const { foreground } = useColorTheme()
  const picks = feed?.forYou
  if (!feed || (!feed.forYou.length && !feed.running)) return null
  return (
    <View className="gap-2">
      <View className="flex-row items-baseline justify-between gap-3 pr-3">
        <View className="min-w-0 flex-1">
          {/* Same heading as the other Home rows (see Shelf). */}
          <Text
            variant="h3"
            className="font-youngserif shrink font-normal tracking-normal"
          >
            For you
          </Text>
          {serverName && (
            <Text numberOfLines={1} className="text-muted-foreground text-sm">
              {serverName}
            </Text>
          )}
        </View>
        <Link href={recommendationsHref(serverUuid)} asChild>
          <Pressable accessibilityRole="button" hitSlop={8}>
            <Text className="text-primary text-sm">
              {picks?.length ? `View all (${picks.length})` : "Discover"}
            </Text>
          </Pressable>
        </Link>
      </View>
      {feed.running && (
        <View className="bg-muted mr-3 flex-row items-center gap-2 self-start rounded-md px-3 py-2">
          <ActivityIndicator
            size="small"
            color={foreground}
            accessible={false}
          />
          <Text
            className="text-sm font-medium"
            accessibilityLiveRegion="polite"
          >
            {stageLabel(feed.running.stage)}
          </Text>
        </View>
      )}
      {!!feed.forYou.length && (
        <ScrollView
          horizontal
          contentContainerClassName="pr-safe-or-4 gap-3"
          showsHorizontalScrollIndicator={false}
        >
          {feed.forYou.slice(0, 3).map((pick) => (
            <PickCard
              key={pick.uuid}
              pick={pick}
              serverUuid={serverUuid}
              horizontal
              showRating={false}
            />
          ))}
        </ScrollView>
      )}
    </View>
  )
}
