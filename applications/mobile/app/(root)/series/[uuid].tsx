import { skipToken } from "@reduxjs/toolkit/query"
import { Link, Stack as RouterStack, useLocalSearchParams } from "expo-router"
import { Ellipsis } from "lucide-react-native"
import { useMemo, useState } from "react"
import { ActivityIndicator, FlatList, View } from "react-native"

import { BackButton } from "@/components/BackButton"
import { LoadingView } from "@/components/LoadingView"
import { MiniPlayerWidget } from "@/components/MiniPlayerWidget"
import { SeriesRequestActions } from "@/components/RequestEntryActions"
import { ScreenBackButton } from "@/components/ScreenBackButton"
import {
  SeriesCatalogRow,
  type SeriesPageBook,
} from "@/components/SeriesCatalogRow"
import { SeriesBookAction } from "@/components/SeriesProgressSection"
import { SeriesProgressBar } from "@/components/SeriesProgressBar"
import { SeriesRequestControls } from "@/components/SeriesRequestControls"
import {
  seriesAnnouncementLabel,
  seriesCardLabel,
} from "@/components/seriesLabel"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Menu } from "@/components/ui/menu"
import { Text } from "@/components/ui/text"
import type { BookWithRelations } from "@/database/books"
import { describeError } from "@/describeError"
import { useRequestServer, useRequestsEnabled } from "@/hooks/useBookRequests"
import { useIsFocused } from "@/hooks/useIsFocused"
import { useReadingPersonalization } from "@/hooks/useReadingPersonalization"
import { useSeriesProgress } from "@/hooks/useSeriesProgress"
import { usesSystemHeader } from "@/lib/nativeChrome"
import {
  useGetSeriesQuery,
  useListBooksQuery,
  useListStatusesQuery,
  useUpdateStatusMutation,
} from "@/store/localApi"
import { type SeriesSuggestionState } from "@/store/readingPersonalization"
import { requestDetailHref, requestPickerHref } from "@/store/requestNavigation"
import { serverApi } from "@/store/serverApi"
import { seriesPosition } from "@/store/seriesProgress"
import type { UUID } from "@/uuid"

const EMPTY_BOOKS: BookWithRelations[] = []

export default function SeriesScreen() {
  const { uuid, server } = useLocalSearchParams<{ uuid: UUID; server?: UUID }>()
  const { data: books = EMPTY_BOOKS, isLoading } = useListBooksQuery()
  const allSeries = useSeriesProgress(books)
  const personalization = useReadingPersonalization(books)
  const series = allSeries.find(
    (entry) =>
      entry.uuid === uuid && (!server || entry.books[0]?.serverUuid === server),
  )
  const { data: metadata } = useGetSeriesQuery({ uuid })
  const { data: statuses } = useListStatusesQuery()
  const [updateStatus] = useUpdateStatusMutation()
  const [confirmBooks, setConfirmBooks] = useState<BookWithRelations[]>([])
  const [marking, setMarking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const readStatus = statuses?.find((status) => status.name === "Read")
  const title = series?.name ?? metadata?.name ?? "Series"
  const focused = useIsFocused()
  const seriesServerUuid = series?.books.find(
    (book) => book.serverUuid,
  )?.serverUuid
  const { serverUuid, username } = useRequestServer(
    seriesServerUuid ?? undefined,
  )
  const requestsEnabled = useRequestsEnabled(seriesServerUuid)
  const suggestionState = personalization.getSeriesState(
    uuid,
    seriesServerUuid ?? null,
  )
  const account =
    seriesServerUuid && serverUuid && username
      ? { serverUuid, username, seriesUuid: uuid }
      : null
  const { currentData, isFetching, isError } =
    serverApi.useGetSeriesCatalogQuery(
      focused && account ? account : skipToken,
      { refetchOnMountOrArgChange: true },
    )
  const catalog = series?.catalog
  const announced = seriesAnnouncementLabel(catalog?.announced?.entry)
  const { rows, next, requestedPositions } = useMemo(() => {
    const seen = new Set<BookWithRelations>()
    const requests = new Map(
      currentData?.status === "found"
        ? currentData.books.map(({ position, requestUuid }) => [
            position,
            requestUuid,
          ])
        : [],
    )
    let next: SeriesPageBook | undefined
    const rows: SeriesPageBook[] = []
    for (const row of catalog?.rows ?? []) {
      const { book, entry, released } = row
      const item = {
        book,
        entry,
        released,
        position: entry.position,
        prequel: row.prequel,
        requestUuid: requests.get(entry.position),
      }
      if (book) seen.add(book)
      if (row === catalog?.next) next = item
      rows.push(item)
    }
    for (const book of series?.books ?? []) {
      if (seen.has(book)) continue
      const row = {
        book,
        entry: undefined,
        position: seriesPosition(book, uuid, catalog?.summary),
      }
      if (!catalog && book === series?.next) next = row
      rows.push(row)
    }
    return { rows, next, requestedPositions: requests }
  }, [catalog, currentData, series, uuid])
  const missing =
    series?.missing.filter((position) => !requestedPositions.get(position)) ??
    []
  const nextMissing = !catalog ? series?.nextMissing : null
  const knownGap = nextMissing != null && series?.missing.includes(nextMissing)
  const gapRequest =
    nextMissing == null ? null : requestedPositions.get(nextMissing)
  const gapHref =
    account && gapRequest
      ? requestDetailHref(account.serverUuid, gapRequest)
      : knownGap && nextMissing != null && requestsEnabled && account
        ? requestPickerHref(account.serverUuid, {
            kind: "gap",
            input: {
              seriesUuid: uuid,
              seriesName: title,
              position: nextMissing,
            },
            work: {
              title: `${title} #${nextMissing}`,
              authors: [
                ...new Set(
                  series?.books.flatMap((book) =>
                    book.authors.map(({ name }) => name),
                  ),
                ),
              ],
              series: { name: title, position: nextMissing },
            },
          })
        : null

  function saveSuggestion(
    state: SeriesSuggestionState | "restore" | undefined,
  ) {
    setError(null)
    void personalization
      .setSeriesState(uuid, seriesServerUuid ?? null, state)
      .catch(() => {
        setError("Could not save your series preference.")
      })
  }

  async function markEarlierBooks() {
    if (!readStatus || marking) return
    const books = confirmBooks
    setConfirmBooks([])
    setError(null)
    setMarking(true)
    try {
      for (const book of books) {
        await updateStatus({
          bookUuid: book.uuid,
          statusUuid: readStatus.uuid,
        }).unwrap()
      }
    } catch (cause) {
      setError(
        `Could not mark all earlier books as read. ${describeError(cause)}`,
      )
    } finally {
      setMarking(false)
    }
  }

  if (isLoading) return <LoadingView />

  return (
    <View className={usesSystemHeader ? "flex-1" : "pt-safe flex-1"}>
      {usesSystemHeader ? (
        <>
          <RouterStack.Header style={{ shadowColor: "transparent" }} />
          <RouterStack.Title style={{ fontFamily: "YoungSerif" }}>
            {title}
          </RouterStack.Title>
          <ScreenBackButton />
        </>
      ) : (
        <View className="px-safe-or-2 flex-row items-center gap-2">
          <BackButton fallback="/series" />
          <Text className="font-youngserif my-2 flex-1" variant="h3">
            {title}
          </Text>
        </View>
      )}
      <FlatList
        data={rows}
        keyExtractor={({ entry, book }) =>
          entry ? `position-${entry.position}` : `book-${book?.uuid}`
        }
        contentContainerClassName="px-safe-or-4 gap-3 pb-40"
        contentInsetAdjustmentBehavior={
          usesSystemHeader ? "automatic" : "never"
        }
        ListHeaderComponent={
          <View className="gap-3 py-3">
            {series && (
              <View className="flex-row items-center justify-between gap-2">
                <View className="min-w-0 flex-1">
                  <Text className="text-primary font-semibold">
                    {seriesCardLabel(series)}
                  </Text>
                  <Text className="text-muted-foreground text-sm">
                    {suggestionState === "following"
                      ? "Following"
                      : suggestionState === "paused"
                        ? "Suggestions paused"
                        : suggestionState === "hidden"
                          ? "Suggestions hidden"
                          : "Series suggestions"}
                  </Text>
                </View>
                <Menu
                  actions={[
                    ...(suggestionState === "following"
                      ? [
                          {
                            id: "unfollow",
                            title: "Unfollow",
                            onPress: () => saveSuggestion(undefined),
                          },
                        ]
                      : [
                          {
                            id: "follow",
                            title: "Follow series",
                            onPress: () => saveSuggestion("following"),
                          },
                        ]),
                    ...(suggestionState === "paused" ||
                    suggestionState === "hidden"
                      ? [
                          {
                            id: "restore",
                            title: "Restore suggestions",
                            onPress: () => saveSuggestion("restore"),
                          },
                        ]
                      : [
                          {
                            id: "pause",
                            title: "Pause series suggestions",
                            onPress: () => saveSuggestion("paused"),
                          },
                        ]),
                    ...(suggestionState === "hidden"
                      ? []
                      : [
                          {
                            id: "hide",
                            title: "Stop suggesting this series",
                            onPress: () => saveSuggestion("hidden"),
                          },
                        ]),
                  ]}
                >
                  <Button
                    variant="outline"
                    size="flex"
                    className="min-h-11 gap-2 px-3"
                    accessibilityLabel={`Suggestion controls for ${title}`}
                  >
                    <Icon as={Ellipsis} size={18} />
                    <Text>Suggestions</Text>
                  </Button>
                </Menu>
              </View>
            )}
            {catalog && (
              <>
                <SeriesProgressBar rows={catalog.mainRows} />
                <SeriesRequestControls
                  key={`${serverUuid ?? ""}:${username ?? ""}:${uuid}`}
                  account={account}
                  positions={missing}
                  checkingCatalog={isFetching}
                  catalogCurrent={currentData?.status === "found" && !isError}
                />
              </>
            )}
            {series && !catalog && (
              <Text className="text-muted-foreground text-sm">
                {series.owned} {series.owned === 1 ? "book" : "books"} owned
                {series.furthestRead === null
                  ? ""
                  : ` · Read through #${series.furthestRead}`}
              </Text>
            )}
            {announced && (
              <Text className="text-muted-foreground text-sm">{announced}</Text>
            )}
            {next && (
              <SeriesCatalogRow
                item={next}
                seriesUuid={uuid}
                serverUuid={serverUuid}
                requestsEnabled={requestsEnabled}
                bookAction={next.book && <SeriesBookAction book={next.book} />}
                next
                featured
              />
            )}
            {knownGap && (
              <View className="bg-card border-border items-start gap-2 rounded-lg border p-3">
                <Text className="font-semibold">Next: Book {nextMissing}</Text>
                <Text className="text-muted-foreground text-sm">
                  This volume isn’t in your library.
                </Text>
                {gapHref && (
                  <Link href={gapHref} asChild>
                    <Button variant="outline" className="min-h-11">
                      <Text>
                        {gapRequest
                          ? "View request"
                          : `Find book ${nextMissing}`}
                      </Text>
                    </Button>
                  </Link>
                )}
              </View>
            )}
            {isFetching && !catalog && !currentData && (
              <View className="flex-row items-center gap-2">
                <ActivityIndicator size="small" />
                <Text className="text-muted-foreground text-sm">
                  Looking up series…
                </Text>
              </View>
            )}
            {!catalog && currentData?.status === "not_found" && (
              <>
                <Text className="text-muted-foreground text-sm">
                  The catalog doesn’t list this series.
                </Text>
                {series && !knownGap && !next && (
                  <SeriesRequestActions seriesUuid={uuid} series={series} />
                )}
              </>
            )}
            {series && series.behind.length > 0 && (
              <View className="items-start gap-2">
                <Text className="text-muted-foreground text-sm">
                  {series.behind.length} earlier{" "}
                  {series.behind.length === 1 ? "book is" : "books are"} not
                  marked read.
                </Text>
                <Button
                  variant="outline"
                  disabled={marking || !readStatus}
                  onPress={() => setConfirmBooks(series.behind)}
                  accessibilityLabel="Mark earlier books as read"
                >
                  <Text>
                    {marking ? "Marking…" : "Mark earlier books as read"}
                  </Text>
                </Button>
              </View>
            )}
            {error && (
              <Text
                className="text-destructive text-sm"
                accessibilityLiveRegion="polite"
              >
                {error}
              </Text>
            )}
          </View>
        }
        ListEmptyComponent={
          isFetching ? undefined : (
            <Text className="text-muted-foreground py-8">
              No books in this series.
            </Text>
          )
        }
        renderItem={({ item }) => (
          <SeriesCatalogRow
            item={item}
            seriesUuid={uuid}
            serverUuid={serverUuid}
            requestsEnabled={requestsEnabled}
            next={next === item}
          />
        )}
      />
      <MiniPlayerWidget />
      <AlertDialog
        open={confirmBooks.length > 0}
        onOpenChange={(open) => {
          if (!open) setConfirmBooks([])
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Mark earlier books as read?</AlertDialogTitle>
            <AlertDialogDescription>
              Mark {confirmBooks.length} earlier{" "}
              {confirmBooks.length === 1 ? "book" : "books"} in {title} as Read.
              Reading positions will not change.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <Text>Cancel</Text>
            </AlertDialogCancel>
            <AlertDialogAction
              onPress={() => {
                void markEarlierBooks()
              }}
            >
              <Text>Mark as read</Text>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </View>
  )
}
