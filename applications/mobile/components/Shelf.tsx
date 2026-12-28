import { type HrefObject, Link, useRouter } from "expo-router"
import { BookOpen } from "lucide-react-native"
import {
  Alert,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native"
import { FlatList } from "react-native-gesture-handler"

import { type BookWithRelations } from "@/database/books"
import { type HomePreferences } from "@/database/preferencesTypes"
import { type ReadingPersonalizationControls } from "@/hooks/useReadingPersonalization"
import { getBookResume } from "@/store/continueReading"
import { type HomeItem } from "@/store/homeSections"

import { BookThumbnail } from "./BookThumbnail"
import { CatalogSeriesThumbnail } from "./CatalogSeriesThumbnail"
import { SeriesBookAction } from "./SeriesProgressSection"
import { Stack } from "./ui/Stack"
import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
import { type MenuAction } from "./ui/menu"
import { Text } from "./ui/text"

const BASE_COVER_WIDTH: Record<HomePreferences["coverSize"], number> = {
  small: 104,
  medium: 124,
  large: 156,
}

/** Shelf cover width for a size preference, a little larger on tablets. */
export function shelfCoverWidth(
  size: HomePreferences["coverSize"],
  screenWidth: number,
) {
  const scale = screenWidth >= 1000 ? 1.25 : screenWidth >= 700 ? 1.1 : 1
  return Math.round(BASE_COVER_WIDTH[size] * scale)
}

type ShelfMode = "reading" | "set-aside" | "shortlist" | "series"

interface Props {
  label: string
  href?: string | HrefObject | undefined
  /** Books, or books with the one-line reason they're shown. */
  items: readonly HomeItem<BookWithRelations>[]
  coverSize?: HomePreferences["coverSize"]
  showSeriesPosition?: boolean
  /** The full count for "View all", when the row shows fewer. */
  total?: number | undefined
  mode?: ShelfMode | undefined
  personalization?: ReadingPersonalizationControls | undefined
}

export function Shelf({
  label,
  href,
  items,
  coverSize = "medium",
  showSeriesPosition = true,
  total,
  mode,
  personalization,
}: Props) {
  const router = useRouter()
  const { width } = useWindowDimensions()

  if (!items.length) return null

  const coverWidth = shelfCoverWidth(coverSize, width)

  return (
    <Stack>
      <View className="flex-row items-baseline justify-between gap-3 pr-3">
        {/* YoungSerif has a single weight, and Android measures negative
            letter spacing too narrow; either cuts or wraps the heading. */}
        <Text
          variant="h3"
          numberOfLines={1}
          className="font-youngserif min-w-0 flex-1 font-normal tracking-normal"
        >
          {label}
        </Text>

        {href && items.length > 0 && (
          <TouchableOpacity
            accessibilityLabel={`View all ${total ?? items.length} items in ${label}`}
            accessibilityRole="link"
            onPress={() => router.push(href)}
            className="flex-row items-center"
          >
            <Text className="text-primary text-sm">
              View all ({total ?? items.length})
            </Text>
          </TouchableOpacity>
        )}
      </View>

      <FlatList
        horizontal
        initialNumToRender={Math.ceil(width / (coverWidth + 16)) + 1}
        windowSize={3}
        data={items}
        keyExtractor={shelfItemKey}
        contentContainerClassName="gap-4 pr-safe-or-4"
        renderItem={({ item }) => (
          <ShelfItem
            item={item}
            width={coverWidth}
            mode={mode}
            personalization={personalization}
            showSeriesPosition={showSeriesPosition}
          />
        )}
      />
    </Stack>
  )
}

export function shelfItemKey(item: HomeItem<BookWithRelations>) {
  if ("book" in item) return `${item.book.uuid}:${item.seriesUuid ?? ""}`
  if ("catalog" in item)
    return `${item.serverUuid}:${item.seriesUuid}:${item.catalog.position}`
  return `${item.serverUuid ?? ""}:${item.seriesUuid}:gap:${item.missingPosition}`
}

export function ShelfItem({
  item,
  width,
  showSeriesPosition = true,
  mode,
  personalization,
}: {
  item: HomeItem<BookWithRelations>
  width: number
  showSeriesPosition?: boolean
  mode?: ShelfMode | undefined
  personalization?: ReadingPersonalizationControls | undefined
}) {
  if ("missingPosition" in item) {
    return (
      <Link
        href={{
          pathname: "/series/[uuid]",
          params: {
            uuid: item.seriesUuid,
            ...(item.serverUuid ? { server: item.serverUuid } : {}),
          },
        }}
        asChild
      >
        <TouchableOpacity
          style={{ width }}
          className="bg-card border-border gap-2 self-start rounded-lg border p-3"
          accessibilityRole="link"
          accessibilityLabel={`Find missing book ${item.missingPosition} in ${item.seriesName}`}
        >
          <Icon as={BookOpen} size={22} className="text-muted-foreground" />
          <Text className="font-semibold" numberOfLines={2}>
            {item.seriesName}
          </Text>
          <Text className="text-muted-foreground text-sm">
            {item.known
              ? `Book ${item.missingPosition} is missing`
              : `Look for book ${item.missingPosition}`}
          </Text>
          <Text className="text-primary text-sm">View series</Text>
        </TouchableOpacity>
      </Link>
    )
  }
  if ("catalog" in item) {
    return (
      <View className="gap-1 self-start" style={{ width }}>
        <CatalogSeriesThumbnail
          item={item}
          width={width}
          showSeriesPosition={showSeriesPosition}
        />
        <Link
          href={{
            pathname: "/series/[uuid]",
            params: { uuid: item.seriesUuid, server: item.serverUuid },
          }}
          asChild
        >
          <Button
            variant="ghost"
            size="sm"
            className="min-h-11 self-start"
            accessibilityLabel={`View series ${item.catalog.work.series.name}`}
          >
            <Text>View series</Text>
          </Button>
        </Link>
      </View>
    )
  }
  const { book, reason, seriesUuid } = item
  const personal = personalization?.books.get(book.uuid)
  const resume =
    mode === "reading"
      ? getBookResume(book, personal?.session)?.session
      : undefined
  let readingActions: MenuAction[] | undefined
  if (personalization && (mode === "reading" || mode === "set-aside")) {
    const handle = (change: Promise<void>) => {
      void change.catch(() => Alert.alert("Could not update your reading list"))
    }
    readingActions =
      mode === "set-aside"
        ? [
            {
              id: "restore-reading",
              title: "Restore to Also reading",
              onPress: () =>
                handle(personalization.setBookDisposition(book, "restored")),
            },
          ]
        : [
            {
              id: "pin-reading",
              title:
                personal?.pinnedAt === undefined
                  ? "Pin to Also reading"
                  : "Unpin",
              onPress: () => handle(personalization.togglePin(book)),
            },
            {
              id: "pause-reading",
              title: "Set aside",
              onPress: () =>
                handle(personalization.setBookDisposition(book, "paused")),
            },
            {
              id: "remove-reading",
              title: "Remove from Also reading",
              onPress: () =>
                handle(personalization.setBookDisposition(book, "removed")),
            },
          ]
  }
  return (
    <View style={{ width }} className="gap-1">
      <BookThumbnail
        book={book}
        width={width}
        caption={reason}
        showSeriesPosition={showSeriesPosition}
        resume={resume}
        readingActions={readingActions}
        showMenu={mode !== undefined}
        seriesUuid={seriesUuid}
      />
      {mode === "series" && <SeriesBookAction book={book} />}
    </View>
  )
}
