import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router"
import {
  ArrowDownAZ,
  LayoutGrid,
  List,
  SlidersHorizontal,
  X,
} from "lucide-react-native"
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import {
  Alert,
  BackHandler,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { BookDetails } from "@/components/BookDetails"
import { BookThumbnailImage } from "@/components/BookThumbnail"
import {
  type Directory,
  FilterSummary,
  LibraryFilters,
  activeFilters,
  useDirectory,
} from "@/components/LibraryFilters"
import { useNavigationRailWidth } from "@/components/LibraryNavigation"
import { LoadingView } from "@/components/LoadingView"
import { MiniPlayerWidget } from "@/components/MiniPlayerWidget"
import { DOWNLOAD_FORMAT_LABEL } from "@/components/bookDownloadState"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { Menu } from "@/components/ui/menu"
import { Text } from "@/components/ui/text"
import type { BookWithRelations as Book } from "@/database/books"
import { useAccountPreference } from "@/hooks/useAccountPreference"
import { useIsFocused } from "@/hooks/useIsFocused"
import {
  useLibraryIndex,
  useSavedLibraryFilters,
} from "@/hooks/useLibraryShelves"
import { useListAllServerBooks } from "@/hooks/useListAllServerBooks"
import { cn } from "@/lib/utils"
import { isPaused, percent, progressOf } from "@/store/homeSections"
import {
  audioSeconds,
  formats,
  hasFormat,
  initialFilter,
  libraryBooks,
  type LibraryFilter,
  sorts,
} from "@/store/library"
import { useListBooksQuery, useListServersQuery } from "@/store/localApi"
import { activeAccountsKey } from "@/store/readingPersonalization"
import { getFeaturedSeries } from "@/store/seriesProgress"
import { randomUUID, type UUID } from "@/uuid"

const emptyBooks: Book[] = []
const defaults = { filter: initialFilter, grid: true }

const LibraryItem = memo(function LibraryItem({
  book,
  grid,
  width,
  paused,
  duration,
  selected,
  onOpen,
}: {
  book: Book
  grid: boolean
  width: number
  paused: boolean
  duration: number | undefined
  selected: boolean
  onOpen: (uuid: UUID) => void
}) {
  const available = formats.filter((format) => hasFormat(book, format, false))
  const downloaded = available.filter((format) => hasFormat(book, format, true))
  const percentRead = progressOf(book)
  const status = paused ? "Paused" : book.status?.name
  const series = getFeaturedSeries(book)
  const progress = [
    status,
    percentRead && status !== "Read" ? percent(percentRead) : null,
    downloaded.length ? "Offline" : null,
  ]
    .filter(Boolean)
    .join(" · ")
  const cover = grid ? width - 12 : 68
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={() => onOpen(book.uuid)}
      style={grid ? { width } : undefined}
      className={cn(
        "active:bg-secondary gap-2 p-1.5",
        grid
          ? "rounded-lg"
          : "border-border flex-row items-center border-b py-3",
        selected && "bg-accent",
      )}
    >
      <BookThumbnailImage
        book={book}
        width={cover}
        height={Math.round(cover * 1.48)}
      />
      <View className={cn("gap-0.5", !grid && "min-w-0 flex-1")}>
        <Text numberOfLines={2} className="font-semibold">
          {book.title}
        </Text>
        {!!book.authors.length && (
          <Text numberOfLines={1} className="text-muted-foreground text-sm">
            {book.authors.map(({ name }) => name).join(", ")}
          </Text>
        )}
        {!grid && series && (
          <Text numberOfLines={1} className="text-sm">
            {series.name}
            {series.position != null ? ` · #${series.position}` : ""}
          </Text>
        )}
        {!grid && (
          <Text className="text-muted-foreground text-sm">
            {available
              .map(
                (format) =>
                  `${DOWNLOAD_FORMAT_LABEL[format]}${downloaded.includes(format) ? " ↓" : ""}`,
              )
              .join(" · ")}
            {duration ? ` · ${Math.round(duration / 360) / 10}h` : ""}
          </Text>
        )}
        {!!progress && (
          <Text className="text-muted-foreground text-xs">{progress}</Text>
        )}
        {!grid && (book.userBookRating || book.listenerRating) && (
          <Text className="text-sm">
            {[
              book.userBookRating && `Mine ${book.userBookRating.rating}/5`,
              book.listenerRating &&
                `Listeners ${book.listenerRating.average}/5`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        )}
      </View>
    </Pressable>
  )
})

function Library({ books }: { books: Book[] }) {
  const prefs = useAccountPreference("library.view", defaults)
  const saved = useSavedLibraryFilters()
  const { grid, filter } = prefs.value
  const [query, setQuery] = useState("")
  const deferred = useDeferredValue(query)
  const [selected, setSelected] = useState<UUID | null>(null)
  const [panel, setPanel] = useState<"filters" | "save" | Directory | null>(
    null,
  )
  const [title, setTitle] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const { width, height, fontScale } = useWindowDimensions()
  const rail = useNavigationRailWidth()
  const insets = useSafeAreaInsets()
  const [sceneWidth, setSceneWidth] = useState<number>()
  const remaining = (sceneWidth ?? width - rail) - insets.left - insets.right
  const wide = remaining >= 730 && fontScale < 1.65
  const focused = useIsFocused()
  const router = useRouter()
  const { shelf, downloaded } = useLocalSearchParams<{
    shelf?: string
    downloaded?: string
  }>()
  const { isLoading, refetch } = useListAllServerBooks()
  const { index, loading, failed } = useLibraryIndex(books, [filter])
  const directory = useDirectory(books)
  const results = useMemo(
    () => libraryBooks(books, { ...filter, query: deferred }, index),
    [books, filter, index, deferred],
  )
  const detail =
    wide && selected && results.some((book) => book.uuid === selected)
      ? selected
      : null
  const pane = detail ? Math.min(440, Math.round(remaining * 0.48)) : 0
  const available = remaining - pane - 32
  const columns = grid
    ? Math.max(
        available >= 276 && fontScale <= 1.5 ? 2 : 1,
        Math.floor(available / (138 * Math.min(1.5, Math.max(1, fontScale)))),
      )
    : 1
  const itemWidth = Math.floor(available / columns)
  const list = useRef<FlatList<Book>>(null)
  const anchor = useRef<UUID | null>(null)
  const onVisible = useCallback(
    ({ viewableItems }: { viewableItems: { item: Book }[] }) => {
      if (viewableItems[0]) anchor.current = viewableItems[0].item.uuid
    },
    [],
  )
  // Snapshot the first visible book only when the list needs to remount.
  const [layout, setLayout] = useState({ grid, columns, row: 0 })
  useLayoutEffect(() => {
    if (layout.grid === grid && layout.columns === columns) return
    const uuid = anchor.current
    const position = uuid ? results.findIndex((book) => book.uuid === uuid) : 0
    setLayout({
      grid,
      columns,
      row: Math.floor(Math.max(0, position) / columns),
    })
  }, [columns, grid, layout, results])
  const rowHeight = grid ? Math.round((itemWidth - 12) * 1.48) + 96 : 130
  const rows = Math.ceil(height / rowHeight)
  const resetScroll = useCallback(() => {
    anchor.current = null
    list.current?.scrollToOffset({ offset: 0, animated: false })
  }, [])
  const onOpen = useCallback(
    (uuid: UUID) => {
      if (wide) setSelected(uuid)
      else router.push({ pathname: "/book/[uuid]", params: { uuid } })
    },
    [router, wide],
  )
  const renderItem = useCallback(
    ({ item }: { item: Book }) => (
      <LibraryItem
        book={item}
        grid={grid}
        width={itemWidth}
        paused={isPaused(item, index.now, index.personal.get(item.uuid))}
        duration={grid ? undefined : audioSeconds(item, index)}
        selected={detail === item.uuid}
        onOpen={onOpen}
      />
    ),
    [detail, grid, index, itemWidth, onOpen],
  )
  const { setValue } = prefs
  const change = useCallback(
    (next: LibraryFilter) => {
      setQuery(next.query)
      setPanel(null)
      setSelected(null)
      resetScroll()
      setError(null)
      void setValue((current) => ({
        ...current,
        filter: { ...next, query: "" },
      })).catch(() => setError("Couldn’t save Library filters. Try again."))
    },
    [resetScroll, setValue],
  )
  useEffect(() => {
    if (!focused || !saved.ready || !prefs.ready || (!downloaded && !shelf))
      return
    if (downloaded === "true") change({ ...initialFilter, downloaded: true })
    else {
      const match = saved.value.find((row) => row.id === shelf)
      if (match) change(match.filter)
      else setError("This saved shelf is no longer available.")
    }
    router.setParams({ shelf: "", downloaded: "" })
  }, [
    focused,
    saved.ready,
    prefs.ready,
    saved.value,
    shelf,
    downloaded,
    router,
    change,
  ])
  useFocusEffect(
    useCallback(() => {
      if (!detail) return
      const listener = BackHandler.addEventListener("hardwareBackPress", () => {
        setSelected(null)
        return true
      })
      return () => listener.remove()
    }, [detail]),
  )
  async function save() {
    const name = title.trim()
    if (!name || saving) return
    if (
      saved.value.some(
        (shelf) => shelf.title.toLowerCase() === name.toLowerCase(),
      )
    ) {
      setError("Choose a different name for this shelf.")
      return
    }
    setSaving(true)
    try {
      await saved.setValue((previous) => [
        ...previous,
        {
          id: `local:${randomUUID()}`,
          title: name,
          filter: { ...filter, query },
        },
      ])
      setPanel(null)
      setError(null)
    } catch {
      setError("Couldn’t save this shelf. Try again.")
    } finally {
      setSaving(false)
    }
  }
  const current = { ...filter, query }
  const count = activeFilters(filter).length
  if (!prefs.ready || !saved.ready) return <LoadingView />
  const browse = [
    { id: "author", title: "Authors", onPress: () => setPanel("author") },
    ...(directory.lists.collection.size
      ? [
          {
            id: "collection",
            title: "Collections",
            onPress: () => setPanel("collection"),
          },
        ]
      : []),
    {
      id: "shortlist",
      title: "Shortlist",
      onPress: () => router.push("/shortlist"),
    },
    ...(directory.lists.shelf.size
      ? [
          {
            id: "shelf",
            title: "Server shelves",
            onPress: () => setPanel("shelf"),
          },
        ]
      : []),
  ]
  const groupedBrowse =
    available / Math.max(1, fontScale) < 360 + (browse.length - 2) * 130
  return (
    <View
      className="pt-safe flex-1 flex-row"
      onLayout={({ nativeEvent }) => setSceneWidth(nativeEvent.layout.width)}
    >
      <View className="px-safe-or-4 min-w-0 flex-1">
        <View className="flex-row items-center gap-1 py-1">
          <Text
            className="font-youngserif mr-auto shrink text-2xl"
            accessibilityRole="header"
          >
            Library
          </Text>
          <Menu
            actions={sorts.map((sort) => ({
              title: sort,
              state: filter.sort === sort ? "on" : "off",
              onPress: () => change({ ...current, sort }),
            }))}
          >
            <Button
              variant="ghost"
              size="icon"
              accessibilityLabel={`Sort by: ${filter.sort}`}
            >
              <Icon as={ArrowDownAZ} size={21} />
            </Button>
          </Menu>
          <Button
            variant="ghost"
            size="icon"
            accessibilityLabel={grid ? "Use list view" : "Use grid view"}
            onPress={() =>
              void setValue((current) => ({
                ...current,
                grid: !current.grid,
              })).catch(() => setError("Couldn’t save Library layout."))
            }
          >
            <Icon as={grid ? List : LayoutGrid} size={21} />
          </Button>
        </View>
        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1 justify-center">
            <Input
              className="pr-10"
              accessibilityLabel="Search Library"
              value={query}
              onChangeText={(text) => {
                resetScroll()
                setQuery(text)
              }}
              returnKeyType="search"
              placeholder={
                groupedBrowse
                  ? "Search library"
                  : "Search books, authors, narrators…"
              }
            />
            {!!query && (
              <Button
                className="absolute right-0"
                variant="ghost"
                size="icon"
                accessibilityLabel="Clear search"
                onPress={() => {
                  setQuery("")
                  resetScroll()
                }}
              >
                <Icon as={X} size={18} />
              </Button>
            )}
          </View>
          <Button
            variant="outline"
            accessibilityLabel={`Filters, ${count} active`}
            onPress={() => setPanel("filters")}
          >
            <Icon as={SlidersHorizontal} size={17} />
            <Text>{count ? `Filters (${count})` : "Filters"}</Text>
          </Button>
        </View>
        <ScrollView
          horizontal
          className="grow-0"
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="items-center gap-1 py-1"
        >
          <Menu
            actions={[
              ...saved.value.map((row) => ({
                id: row.id,
                title: row.title,
                onPress: () => change(row.filter),
              })),
              {
                id: "save",
                title: "Save as shelf…",
                onPress: () => {
                  setTitle("")
                  setError(null)
                  setPanel("save")
                },
              },
              ...saved.value.map((row) => ({
                id: `delete-${row.id}`,
                title: `Remove “${row.title}”`,
                attributes: { destructive: true },
                onPress: () =>
                  Alert.alert(
                    "Remove saved shelf?",
                    `“${row.title}” will also leave Home. Your books won’t change.`,
                    [
                      { text: "Cancel", style: "cancel" },
                      {
                        text: "Remove",
                        style: "destructive",
                        onPress: () =>
                          void saved
                            .setValue((list) =>
                              list.filter((shelf) => shelf.id !== row.id),
                            )
                            .catch(() =>
                              setError("Couldn’t remove this shelf."),
                            ),
                      },
                    ],
                  ),
              })),
            ]}
          >
            <Button
              variant="ghost"
              className={groupedBrowse ? "px-1" : "px-2"}
              accessibilityLabel="Saved shelves"
            >
              <Text className={cn(groupedBrowse && "text-sm")}>Shelves</Text>
            </Button>
          </Menu>
          <Button
            variant={filter.downloaded ? "secondary" : "ghost"}
            className={groupedBrowse ? "px-1" : "px-2"}
            accessibilityState={{ selected: filter.downloaded }}
            onPress={() =>
              change({ ...current, downloaded: !filter.downloaded })
            }
          >
            <Text className={cn(groupedBrowse && "text-sm")}>Downloaded</Text>
          </Button>
          {groupedBrowse ? (
            <Menu actions={browse}>
              <Button
                variant="ghost"
                className="px-1"
                accessibilityLabel="Browse library"
              >
                <Text className="text-sm">Browse</Text>
              </Button>
            </Menu>
          ) : (
            browse.map(({ id, title, onPress }) => (
              <Button
                key={id}
                variant="ghost"
                className="px-2"
                onPress={onPress}
              >
                <Text>{title}</Text>
              </Button>
            ))
          )}
        </ScrollView>
        <FilterSummary filter={current} directory={directory} change={change} />
        <View className="flex-row items-center justify-between py-1">
          <Text
            className="text-muted-foreground text-sm"
            accessibilityLiveRegion="polite"
          >
            {loading
              ? "Checking metadata…"
              : `${results.length} ${results.length === 1 ? "book" : "books"}`}
          </Text>
          <Text className="text-muted-foreground shrink text-sm">
            {filter.sort}
          </Text>
        </View>
        {(failed || (error && !panel)) && (
          <Text accessibilityRole="alert" className="text-destructive">
            {error ??
              "Some saved metadata is unavailable. Results may be incomplete."}
          </Text>
        )}
        <FlatList
          ref={list}
          key={`${layout.grid}:${layout.columns}`}
          numColumns={layout.columns}
          windowSize={5}
          initialNumToRender={rows}
          maxToRenderPerBatch={rows}
          data={results}
          keyExtractor={(item) => item.uuid}
          initialScrollIndex={
            layout.row * layout.columns < results.length ? layout.row : 0
          }
          onViewableItemsChanged={onVisible}
          onScrollToIndexFailed={({ index, averageItemLength }) =>
            list.current?.scrollToOffset({
              offset: index * (averageItemLength || rowHeight),
              animated: false,
            })
          }
          refreshing={isLoading}
          onRefresh={refetch}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="pb-40"
          className="flex-1"
          ListEmptyComponent={
            loading ? undefined : (
              <View className="items-start gap-3 pt-6">
                <Text>
                  {!books.length
                    ? "No books on this device yet."
                    : "No books match this selection."}
                </Text>
                {!books.length ? (
                  <Button
                    variant="outline"
                    onPress={() => router.push("/server")}
                  >
                    <Text>Connect a library</Text>
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    onPress={() => change(initialFilter)}
                  >
                    <Text>Show all books</Text>
                  </Button>
                )}
              </View>
            )
          }
          renderItem={renderItem}
        />
        <MiniPlayerWidget />
      </View>
      {!!detail && (
        <View className="border-border border-l" style={{ width: pane }}>
          <BookDetails
            key={detail}
            uuid={detail}
            onClose={() => setSelected(null)}
          />
        </View>
      )}
      {!!panel && panel !== "save" && (
        <LibraryFilters
          filter={current}
          directory={directory}
          initialDirectory={panel === "filters" ? null : panel}
          apply={change}
          close={() => setPanel(null)}
        />
      )}
      {panel === "save" && (
        <Modal transparent visible onRequestClose={() => setPanel(null)}>
          <View className="pt-safe flex-1 items-center bg-black/40 px-5">
            <View className="bg-background mt-10 w-full max-w-md gap-4 rounded-xl p-5">
              <Text variant="h3">Save as shelf</Text>
              <Text>
                Keep these filters and sort order on this device. New matches
                appear automatically. Choose whether to show it in Customize
                Home.
              </Text>
              <Input
                autoFocus
                value={title}
                maxLength={72}
                onChangeText={setTitle}
                accessibilityLabel="Shelf name"
                placeholder="Shelf name"
              />
              {error && (
                <Text accessibilityRole="alert" className="text-destructive">
                  {error}
                </Text>
              )}
              <View className="flex-row justify-end gap-2">
                <Button
                  variant="ghost"
                  disabled={saving}
                  onPress={() => {
                    setPanel(null)
                    setError(null)
                  }}
                >
                  <Text>Cancel</Text>
                </Button>
                <Button
                  disabled={!title.trim() || saving}
                  onPress={() => void save()}
                >
                  <Text>Save shelf</Text>
                </Button>
              </View>
            </View>
          </View>
        </Modal>
      )}
    </View>
  )
}

export default function LibraryScreen() {
  const {
    currentData: books,
    isError,
    isLoading,
    refetch,
  } = useListBooksQuery()
  const { currentData: servers } = useListServersQuery()
  if (isError)
    return (
      <View className="pt-safe mx-4 items-start gap-3">
        <Text>Couldn’t read the local library.</Text>
        <Button onPress={() => refetch()}>
          <Text>Retry</Text>
        </Button>
      </View>
    )
  if (!servers || isLoading) return <LoadingView />
  return (
    <Library key={activeAccountsKey(servers)} books={books ?? emptyBooks} />
  )
}
