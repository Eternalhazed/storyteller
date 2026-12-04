import { Link } from "expo-router"
import { Pressable, View } from "react-native"

import { useRequestsEnabled } from "@/hooks/useBookRequests"
import { useCatalogBookRequest } from "@/hooks/useCatalogBookRequest"
import { type HomeCatalogItem } from "@/store/homeSections"
import { getRequestCard } from "@/store/requestCard"
import { requestDetailHref } from "@/store/requestNavigation"
import { catalogBookPickerHref } from "@/store/seriesRequests"

import { RecommendationCover } from "./RecommendationCards"
import { formatSeriesReleaseDate } from "./seriesLabel"
import { Text } from "./ui/text"

export function CatalogSeriesThumbnail({
  item: { catalog: entry, released, releasedCount, serverUuid, seriesUuid },
  width,
  showSeriesPosition,
}: {
  item: HomeCatalogItem
  width: number
  showSeriesPosition: boolean
}) {
  const enabled = useRequestsEnabled(released ? serverUuid : undefined)
  const request = useCatalogBookRequest(
    released ? serverUuid : undefined,
    entry,
  )
  const href = request
    ? requestDetailHref(serverUuid, request.uuid)
    : released && enabled
      ? catalogBookPickerHref(serverUuid, seriesUuid, entry)
      : null
  const status = request
    ? `Requested · ${getRequestCard(request).status}`
    : !released && entry.releaseDate
      ? `Out ${formatSeriesReleaseDate(entry.releaseDate)}`
      : "Not in your library"
  const content = (
    <>
      <RecommendationCover url={entry.coverUrl} className="w-full" />
      <Text className="font-semibold" numberOfLines={2}>
        {entry.work.title}
      </Text>
      {released && showSeriesPosition && (
        <Text className="text-muted-foreground text-sm">
          Book {entry.position} of {releasedCount}
        </Text>
      )}
      <Text className="text-primary text-sm" numberOfLines={2}>
        {status}
      </Text>
    </>
  )
  return href ? (
    <Link href={href} asChild>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`${request ? "Request for" : "Get"} ${entry.work.title}. ${status}`}
        className="gap-1"
        style={{ width }}
      >
        {content}
      </Pressable>
    </Link>
  ) : (
    <View className="gap-1" style={{ width }}>
      {content}
    </View>
  )
}
