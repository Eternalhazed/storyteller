import { Stack, useLocalSearchParams } from "expo-router"
import { useMemo } from "react"
import { FlatList, View, useWindowDimensions } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { BackButton } from "@/components/BackButton"
import { BookGrid } from "@/components/BookGrid"
import { THUMBNAIL_HEIGHT_RATIO } from "@/components/BookThumbnail"
import { ScreenBackButton } from "@/components/ScreenBackButton"
import { ShelfItem, shelfItemKey } from "@/components/Shelf"
import { calculateBookGridLayout } from "@/components/bookGridLayout"
import { Text } from "@/components/ui/text"
import { type BookWithRelations } from "@/database/books"
import { type Collection } from "@/database/collections"
import { useGridPosition } from "@/hooks/useGridPosition"
import { useHomeSeriesInputs } from "@/hooks/useHomeSeriesInputs"
import { useReadingPersonalization } from "@/hooks/useReadingPersonalization"
import { useServerShelves } from "@/hooks/useServerShelves"
import { usesSystemHeader } from "@/lib/nativeChrome"
import { type HomeItem, buildHomeSections } from "@/store/homeSections"
import { useListBooksQuery, useListCollectionsQuery } from "@/store/localApi"

const EMPTY_BOOKS: BookWithRelations[] = []
const EMPTY_COLLECTIONS: Collection[] = []
const EMPTY_ITEMS: HomeItem<BookWithRelations>[] = []

/** The Home section each "View all" route shows, in full. */
const SECTION_FOR_TYPE: Record<string, string> = {
  "jump-back-in": "jumpBackIn",
  "also-reading": "jumpBackIn",
  "next-in-series": "nextInSeries",
  "nearly-done": "nearlyDone",
  "to-read": "toRead",
  "recently-added": "recentlyAdded",
  paused: "paused",
}

export default function ShelfScreen() {
  const { type, uuid } = useLocalSearchParams<{ type: string; uuid?: string }>()
  const { data: books = EMPTY_BOOKS } = useListBooksQuery()
  const { data: collections = EMPTY_COLLECTIONS } = useListCollectionsQuery()
  const shelves = useServerShelves()
  const personalization = useReadingPersonalization(books)
  const { seriesNext } = useHomeSeriesInputs(
    books,
    personalization.getSeriesState,
  )
  const { width } = useWindowDimensions()
  const { left, right } = useSafeAreaInsets()
  const { numColumns, thumbnailWidth } = calculateBookGridLayout(
    width - left - right,
  )

  const sectionId =
    type === "shelf" && uuid ? `shelf:${uuid}` : SECTION_FOR_TYPE[type]

  const section = useMemo(() => {
    if (!sectionId) return null
    return (
      buildHomeSections({
        books,
        now: Date.now(),
        continueBookUuid: null,
        shortlist: [],
        seriesNext,
        personalization: personalization.books,
        seriesStarts: [],
        shelves,
        collections,
        order: [sectionId],
        hidden: [],
        dedupe: false,
      }).find((candidate) => candidate.id === sectionId) ?? null
    )
  }, [
    books,
    collections,
    sectionId,
    shelves,
    personalization.books,
    seriesNext,
  ])

  const position = useGridPosition(section?.items ?? EMPTY_ITEMS, numColumns, {
    keyOf: shelfItemKey,
    rowHeight: Math.round(thumbnailWidth * THUMBNAIL_HEIGHT_RATIO) + 70,
  })

  const mode =
    sectionId === "jumpBackIn"
      ? "reading"
      : sectionId === "paused"
        ? "set-aside"
        : sectionId === "nextInSeries"
          ? "series"
          : null
  if (mode && section) {
    return (
      <View className={usesSystemHeader ? "flex-1" : "pt-safe flex-1"}>
        {usesSystemHeader ? (
          <>
            <Stack.Header style={{ shadowColor: "transparent" }} />
            <Stack.Title style={{ fontFamily: "YoungSerif" }}>
              {section.title}
            </Stack.Title>
            <ScreenBackButton />
          </>
        ) : (
          <View className="px-safe-or-2 flex-row items-center gap-2">
            <BackButton />
            <Text className="font-youngserif flex-1" variant="h3">
              {section.title}
            </Text>
          </View>
        )}
        <FlatList
          key={position.key}
          {...position.props}
          data={section.items}
          keyExtractor={shelfItemKey}
          contentInsetAdjustmentBehavior={
            usesSystemHeader ? "automatic" : "never"
          }
          contentContainerClassName="px-safe-or-3 gap-4 pb-12"
          ListHeaderComponent={
            <Text className="text-muted-foreground px-1.5">
              {section.items.length}{" "}
              {section.items.length === 1 ? "item" : "items"}
            </Text>
          }
          ListEmptyComponent={
            <Text className="text-muted-foreground px-1.5 py-6">
              Nothing here yet.
            </Text>
          }
          renderItem={({ item }) => (
            <View className="mx-1.5">
              <ShelfItem
                item={item}
                width={thumbnailWidth}
                mode={mode}
                personalization={personalization}
              />
            </View>
          )}
        />
      </View>
    )
  }

  return (
    <BookGrid
      title={section?.title ?? "Books"}
      books={
        section?.items.flatMap((item) => ("book" in item ? [item.book] : [])) ??
        EMPTY_BOOKS
      }
    />
  )
}
