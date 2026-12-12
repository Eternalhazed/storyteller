import * as DocumentPicker from "expo-document-picker"
import { Link, useRouter } from "expo-router"
import { StatusBar } from "expo-status-bar"
import {
  ChevronRight,
  EllipsisVertical,
  Library,
  Sparkles,
} from "lucide-react-native"
import { useMemo, useRef } from "react"
import {
  Image,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  type ScrollViewInstance,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native"

import { ContinueReading } from "@/components/ContinueReading"
import { HomeRecommendations } from "@/components/HomeRecommendations"
import { HomeRequests } from "@/components/HomeRequests"
import { useNavigationRailWidth } from "@/components/LibraryNavigation"
import { LooksFinishedCard } from "@/components/LooksFinishedCard"
import { Shelf, shelfCoverWidth } from "@/components/Shelf"
import { Group } from "@/components/ui/Group"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { Menu } from "@/components/ui/menu"
import { Text } from "@/components/ui/text"
import { type BookWithRelations } from "@/database/books"
import { type Collection } from "@/database/collections"
import { defaultPreferences } from "@/database/preferencesTypes"
import { useAccountPreference } from "@/hooks/useAccountPreference"
import { useHomeSeriesInputs } from "@/hooks/useHomeSeriesInputs"
import { useIsFocused } from "@/hooks/useIsFocused"
import { useLibraryShelves } from "@/hooks/useLibraryShelves"
import { useListAllServerBooks } from "@/hooks/useListAllServerBooks"
import { useReadingPersonalization } from "@/hooks/useReadingPersonalization"
import { useEnabledRecommendationServers } from "@/hooks/useRecommendations"
import { useServerShelves } from "@/hooks/useServerShelves"
import { useShortlist } from "@/hooks/useShortlist"
import { bookImported } from "@/store/actions"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import {
  type ReadingSession,
  getContinueReading,
} from "@/store/continueReading"
import { buildHomeSections, isSetAside } from "@/store/homeSections"
import {
  useGetGlobalPreferencesQuery,
  useListBooksQuery as useListLocalBooksQuery,
  useListCollectionsQuery,
} from "@/store/localApi"
import { isPeriodical } from "@/store/periodicals"
import { recommendationsHref } from "@/store/recommendations"

const EMPTY_BOOKS: BookWithRelations[] = []
const EMPTY_COLLECTIONS: Collection[] = []

async function pickBookFile() {
  const result = await DocumentPicker.getDocumentAsync({
    type: ["application/epub+zip", "application/epub"],
    copyToCacheDirectory: true,
  })

  if (result.canceled || !result.assets[0]) return null

  return result.assets[0].uri
}

export default function Home() {
  const router = useRouter()
  const dispatch = useAppDispatch()

  const { isLoading, refetch } = useListAllServerBooks()
  const { data: liveBooks = EMPTY_BOOKS } = useListLocalBooksQuery()
  const { data: collections = EMPTY_COLLECTIONS } = useListCollectionsQuery()
  const { data: preferences } = useGetGlobalPreferencesQuery()
  const { value: home } = useAccountPreference(
    "home-layout",
    preferences?.home ?? defaultPreferences.home,
  )

  const isFocused = useIsFocused()
  const recommendationServers = useEnabledRecommendationServers(isFocused)
  const recommendationServer = recommendationServers[0]
  const { width: windowWidth, fontScale } = useWindowDimensions()
  const width = windowWidth - useNavigationRailWidth()
  const labelWidth = width / Math.max(fontScale, 1)
  const books = liveBooks
  const personalization = useReadingPersonalization(books)
  const records = personalization.books
  const playingBookUuid = useAppSelector(({ bookshelf }) =>
    bookshelf.isPlaying ? bookshelf.currentlyPlayingBookUuid : null,
  )
  const playingFormat = useAppSelector(({ bookshelf }) =>
    bookshelf.isPlaying ? bookshelf.currentlyPlayingFormat : null,
  )
  const passageSurface = useAppSelector(({ passage }) =>
    passage.navigation?.context.bookUuid === playingBookUuid
      ? passage.navigation.context.surface
      : null,
  )
  const continueReading = useMemo(() => {
    const remembered = playingBookUuid
      ? records.get(playingBookUuid)?.session
      : null
    const playback: ReadingSession | null =
      playingBookUuid &&
      (playingFormat === "audiobook" || playingFormat === "readaloud")
        ? playingFormat === "readaloud" &&
          (remembered?.mode === "reading" || passageSurface === "text")
          ? { bookUuid: playingBookUuid, mode: "reading", format: "readaloud" }
          : {
              bookUuid: playingBookUuid,
              mode: "listening",
              format: playingFormat,
            }
        : null
    return getContinueReading(
      books.filter(
        (book) =>
          !isPeriodical(book) &&
          (book.uuid === playingBookUuid ||
            !isSetAside(book, records.get(book.uuid))),
      ),
      playback,
      (uuid) => records.get(uuid),
    )
  }, [books, records, playingBookUuid, playingFormat, passageSurface])

  const { bookUuids: shortlist } = useShortlist()
  const shelves = useServerShelves()
  const libraryShelves = useLibraryShelves(books)
  const { seriesNext, seriesStarts, coverLabel } = useHomeSeriesInputs(
    books,
    personalization.getSeriesState,
  )
  const previewSize = Math.max(
    4,
    Math.min(
      12,
      Math.floor(width / (shelfCoverWidth(home.coverSize, width) + 16)) * 2,
    ),
  )

  const sections = useMemo(
    () =>
      buildHomeSections({
        books,
        now: Date.now(),
        continueBookUuid: continueReading?.book.uuid ?? null,
        shortlist,
        seriesNext,
        seriesStarts,
        shelves,
        libraryShelves,
        personalization: records,
        previewSize,
        collections,
        order: home.order,
        hidden: home.hidden,
        dedupe: true,
      }),
    [
      books,
      continueReading,
      shortlist,
      seriesNext,
      seriesStarts,
      shelves,
      libraryShelves,
      records,
      previewSize,
      collections,
      home.order,
      home.hidden,
    ],
  )

  const scrollViewRef = useRef<ScrollViewInstance>(null)
  async function importBook() {
    const uri = await pickBookFile()
    if (uri) dispatch(bookImported({ url: uri, from: "home" }))
  }

  return (
    <View className="pt-safe flex-1 items-center gap-2 bg-transparent">
      <StatusBar verticalBarBehaviorIOS="disabled" />
      <Group className="pr-safe-or-2 pl-safe-or-4 w-full items-center gap-1.5">
        <TouchableOpacity
          accessibilityLabel="Scroll to top"
          accessibilityRole="button"
          onPress={() => {
            scrollViewRef.current?.scrollTo({ y: 0, animated: true })
          }}
        >
          <Image
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            source={require("@/assets/Storyteller_Logo.png")}
            className="h-10 w-10"
          />
        </TouchableOpacity>
        <Link href="/search" asChild>
          <Pressable
            className="min-w-0 flex-1"
            accessibilityRole="link"
            accessibilityLabel="Search books"
          >
            <Input
              className="min-h-8 text-sm opacity-100"
              editable={false}
              focusable={false}
              pointerEvents="none"
              placeholder="Search"
            />
          </Pressable>
        </Link>
        {Platform.OS !== "android" && (
          <Link href="/series" asChild>
            <Button
              variant="ghost"
              size={labelWidth >= 520 ? "sm" : "icon"}
              accessibilityLabel="Series"
            >
              <Icon as={Library} size={22} className="text-primary" />
              {labelWidth >= 520 && (
                <Text numberOfLines={1} className="text-primary">
                  Series
                </Text>
              )}
            </Button>
          </Link>
        )}
        {Platform.OS !== "android" && recommendationServer && (
          <Link href={recommendationsHref(recommendationServer.uuid)} asChild>
            <Button
              variant="ghost"
              size={labelWidth >= 360 ? "sm" : "icon"}
              accessibilityLabel="Discover"
            >
              <Icon as={Sparkles} size={22} className="text-primary" />
              {labelWidth >= 360 && (
                <Text numberOfLines={1} className="text-primary">
                  Discover
                </Text>
              )}
            </Button>
          </Link>
        )}
        <Menu
          actions={[
            {
              id: "customize-home",
              title: "Customize home",
              onPress: () => router.push("/customize-home"),
            },
            {
              id: "set-aside",
              title: "Set aside books",
              onPress: () =>
                router.push({
                  pathname: "/shelf/[type]",
                  params: { type: "paused" },
                }),
            },
            ...(recommendationServers.length > 1
              ? recommendationServers.map((server) => ({
                  id: `recommendations:${server.uuid}`,
                  title: `Discover · ${server.name ?? server.baseUrl}`,
                  onPress: () => router.push(recommendationsHref(server.uuid)),
                }))
              : []),
            {
              id: "import-book",
              title: "Import book",
              onPress: importBook,
            },
            {
              id: "settings",
              title: "Settings",
              onPress: () => router.push("/settings"),
            },
          ]}
        >
          <Button
            variant="ghost"
            size="icon"
            accessibilityLabel="Open home menu"
          >
            <Icon as={EllipsisVertical} size={24} className="text-primary" />
          </Button>
        </Menu>
      </Group>
      <ScrollView
        className="pl-safe-or-6 pr-safe w-full"
        contentContainerClassName="pb-safe-or-8 gap-6"
        ref={scrollViewRef}
        refreshControl={
          <RefreshControl
            refreshing={isLoading}
            onRefresh={() => {
              refetch()
            }}
          />
        }
      >
        <HomeRequests />
        {sections.map((section) => {
          if (section.id === "forYou") {
            return recommendationServers.map((server) => (
              <HomeRecommendations
                key={`for-you:${server.uuid}`}
                serverUuid={server.uuid}
                serverName={
                  recommendationServers.length > 1
                    ? (server.name ?? server.baseUrl)
                    : undefined
                }
                focused={isFocused}
              />
            ))
          }
          if (section.id === "continue") {
            return continueReading && section.items.length ? (
              <View key="continue" className="gap-6">
                <ContinueReading
                  key={`${continueReading.book.uuid}:${continueReading.session.mode}:${continueReading.session.format}`}
                  {...continueReading}
                  seriesLabel={
                    home.showSeriesPosition !== false
                      ? coverLabel(continueReading.book)
                      : null
                  }
                />
                <LooksFinishedCard />
              </View>
            ) : (
              <LooksFinishedCard key="continue" />
            )
          }
          if (section.id === "paused") {
            if (!section.items.length || !section.viewAll) return null
            const viewAll = section.viewAll
            return (
              <Pressable
                key="paused"
                accessibilityRole="link"
                accessibilityLabel={`Set aside books, ${section.total ?? section.items.length}`}
                onPress={() => router.push(viewAll)}
                className="border-border mr-safe-or-4 flex-row items-center gap-2 self-start rounded-full border px-4 py-2"
              >
                <Text className="text-muted-foreground">
                  Set aside · {section.total ?? section.items.length}
                </Text>
                <Icon
                  as={ChevronRight}
                  size={16}
                  className="text-muted-foreground"
                />
              </Pressable>
            )
          }
          return (
            <Shelf
              key={section.id}
              label={section.title}
              items={section.items}
              coverSize={home.coverSize}
              showSeriesPosition={home.showSeriesPosition !== false}
              href={section.viewAll ?? undefined}
              total={section.total}
              mode={
                section.id === "jumpBackIn"
                  ? "reading"
                  : section.id === "shortlist"
                    ? "shortlist"
                    : section.id === "nextInSeries"
                      ? "series"
                      : undefined
              }
              personalization={personalization}
            />
          )
        })}
        {books.length > 0 &&
          !sections.some((section) => section.items.length > 0) && (
            <Link href="/library" asChild>
              <Button className="self-start" variant="outline">
                <Text>Browse your library</Text>
              </Button>
            </Link>
          )}
        {books.length === 0 && (
          <View className="mr-5 items-start gap-3 pt-6">
            <Text variant="h3">Start your library</Text>
            <Text>
              Read an EPUB from this device or connect to your library for
              downloads and synced reading.
            </Text>
            <View className="flex-row flex-wrap gap-2">
              <Button onPress={importBook}>
                <Text>Import book</Text>
              </Button>
              <Button variant="outline" onPress={() => router.push("/server")}>
                <Text>Connect a library</Text>
              </Button>
            </View>
          </View>
        )}
      </ScrollView>
    </View>
  )
}
