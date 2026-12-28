import { Link, useLocalSearchParams } from "expo-router"
import { useEffect, useMemo, useState } from "react"
import {
  FlatList,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { BookThumbnailImage } from "@/components/BookThumbnail"
import { useNavigationRailWidth } from "@/components/LibraryNavigation"
import { LoadingView } from "@/components/LoadingView"
import { MiniPlayerWidget } from "@/components/MiniPlayerWidget"
import { calculateBookGridLayout } from "@/components/bookGridLayout"
import {
  seriesAnnouncementLabel,
  seriesCardLabel,
  seriesNextLabel,
} from "@/components/seriesLabel"
import { Button } from "@/components/ui/button"
import { Text } from "@/components/ui/text"
import { useGridPosition } from "@/hooks/useGridPosition"
import { useSeriesProgress } from "@/hooks/useSeriesProgress"
import { useListBooksQuery } from "@/store/localApi"
import type { SeriesProgress, SeriesState } from "@/store/seriesProgress"

const SORTS = ["Recently active", "Most ahead", "Not started", "A–Z"] as const
const FILTERS: { label: string; value: SeriesState | "all" }[] = [
  { label: "All", value: "all" },
  { label: "In progress", value: "inProgress" },
  { label: "Not started", value: "notStarted" },
  { label: "Caught up", value: "caughtUp" },
]

const ROW_HEIGHT = 88 + 24 + 12
const seriesKey = (entry: SeriesProgress) =>
  `${entry.books[0]?.serverUuid}:${entry.uuid}`

export default function SeriesListScreen() {
  const allSeries = useSeriesProgress()
  const { isLoading } = useListBooksQuery()
  const [sort, setSort] = useState<(typeof SORTS)[number]>("Recently active")
  const params = useLocalSearchParams<{ filter?: string }>()
  const [filter, setFilter] = useState<SeriesState | "all">(
    FILTERS.find(({ value }) => value === params.filter)?.value ?? "all",
  )
  const { width, height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const availableWidth =
    width - insets.left - insets.right - useNavigationRailWidth()
  useEffect(() => {
    const target = FILTERS.find(({ value }) => value === params.filter)
    if (target) setFilter(target.value)
  }, [params.filter])
  const grid = calculateBookGridLayout(availableWidth)
  const columns = Math.max(1, Math.floor(grid.numColumns / 2))
  const cardWidth = Math.floor(
    (availableWidth - 36 - (columns - 1) * 12) / columns,
  )
  const series = useMemo(() => {
    const selected = allSeries.filter(
      (entry) => filter === "all" || entry.state === filter,
    )
    return selected.sort((a, b) => {
      const byName = () => a.name.localeCompare(b.name)
      if (sort === "Most ahead")
        return (
          (b.catalog?.remaining ?? b.ahead.length) -
            (a.catalog?.remaining ?? a.ahead.length) || byName()
        )
      if (sort === "Not started") {
        return (
          Number(b.state === "notStarted") - Number(a.state === "notStarted") ||
          byName()
        )
      }
      if (sort === "A–Z") return byName()
      return b.lastActivity - a.lastActivity || byName()
    })
  }, [allSeries, filter, sort])

  const rows = Math.ceil(height / ROW_HEIGHT)
  const position = useGridPosition(series, columns, {
    keyOf: seriesKey,
    rowHeight: ROW_HEIGHT,
  })
  if (isLoading) return <LoadingView />

  return (
    <View className="flex-1">
      <FlatList
        key={position.key}
        {...position.props}
        data={series}
        windowSize={5}
        initialNumToRender={rows}
        maxToRenderPerBatch={rows}
        keyExtractor={seriesKey}
        contentContainerStyle={{
          paddingLeft: insets.left + 18,
          paddingRight: insets.right + 18,
          paddingBottom: 160,
          gap: 12,
        }}
        columnWrapperStyle={
          position.props.numColumns > 1 ? { gap: 12 } : undefined
        }
        ListHeaderComponent={
          <View className="gap-3 py-3">
            <Text className="text-muted-foreground text-sm">
              {series.length} series
            </Text>
            <View className="gap-2">
              <Text className="text-muted-foreground text-sm">Sort by</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8 }}
              >
                {SORTS.map((option) => (
                  <Button
                    key={option}
                    size="sm"
                    variant={sort === option ? "default" : "outline"}
                    accessibilityLabel={`Sort series: ${option}`}
                    accessibilityState={{ selected: sort === option }}
                    onPress={() => setSort(option)}
                  >
                    <Text>{option}</Text>
                  </Button>
                ))}
              </ScrollView>
            </View>
            <View className="gap-2">
              <Text className="text-muted-foreground text-sm">Show</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8 }}
              >
                {FILTERS.map(({ label, value }) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={filter === value ? "default" : "outline"}
                    accessibilityLabel={`Show series: ${label}`}
                    accessibilityState={{ selected: filter === value }}
                    onPress={() => setFilter(value)}
                  >
                    <Text>{label}</Text>
                  </Button>
                ))}
              </ScrollView>
            </View>
          </View>
        }
        ListEmptyComponent={
          <Text className="text-muted-foreground py-8">
            {allSeries.length
              ? "No series match this filter."
              : "Books with series will appear here."}
          </Text>
        }
        renderItem={({ item }) => {
          const cover = item.next ?? item.books[0]
          const next = item.catalog?.next
          const nextLabel = next
            ? seriesNextLabel(next.entry, next.book?.title)
            : null
          const announced = seriesAnnouncementLabel(
            item.catalog?.announced?.entry,
          )
          return (
            <Link
              href={{
                pathname: "/series/[uuid]",
                params: {
                  uuid: item.uuid,
                  ...(item.books[0]?.serverUuid
                    ? { server: item.books[0].serverUuid }
                    : {}),
                },
              }}
              asChild
            >
              <Pressable
                accessibilityRole="link"
                className="border-border bg-card active:bg-secondary flex-row items-start gap-3 rounded-lg border p-3"
                style={{ width: cardWidth }}
                accessibilityLabel={[
                  item.name,
                  seriesCardLabel(item),
                  nextLabel,
                  announced,
                ]
                  .filter(Boolean)
                  .join(", ")}
              >
                {cover && (
                  <BookThumbnailImage
                    book={cover}
                    width={58}
                    height={88}
                    showActions={false}
                  />
                )}
                <View className="min-w-0 flex-1 gap-1">
                  <Text numberOfLines={2} className="text-base font-semibold">
                    {item.name}
                  </Text>
                  {!item.catalog && (
                    <Text className="text-muted-foreground text-sm">
                      {item.owned} {item.owned === 1 ? "book" : "books"} owned
                    </Text>
                  )}
                  <Text className="text-primary text-sm font-semibold">
                    {seriesCardLabel(item)}
                  </Text>
                  {nextLabel && (
                    <Text className="text-muted-foreground text-sm">
                      {nextLabel}
                    </Text>
                  )}
                  {announced && (
                    <Text className="text-muted-foreground text-sm">
                      {announced}
                    </Text>
                  )}
                </View>
              </Pressable>
            </Link>
          )
        }}
      />
      <MiniPlayerWidget />
    </View>
  )
}
