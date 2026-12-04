import { skipToken } from "@reduxjs/toolkit/query"
import { Stack as RouterStack, useLocalSearchParams } from "expo-router"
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
import { seriesCardLabel } from "@/components/seriesLabel"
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
import { Text } from "@/components/ui/text"
import type { BookWithRelations } from "@/database/books"
import { describeError } from "@/describeError"
import { useRequestServer, useRequestsEnabled } from "@/hooks/useBookRequests"
import { useIsFocused } from "@/hooks/useIsFocused"
import { usesSystemHeader } from "@/lib/nativeChrome"
import {
  useGetSeriesQuery,
  useListBooksQuery,
  useListStatusesQuery,
  useUpdateStatusMutation,
} from "@/store/localApi"
import { serverApi } from "@/store/serverApi"
import { getSeriesProgressByUuid } from "@/store/seriesProgress"
import type { UUID } from "@/uuid"

const EMPTY_BOOKS: BookWithRelations[] = []

export default function SeriesScreen() {
  const { uuid } = useLocalSearchParams() as { uuid: UUID }
  const { data: books = EMPTY_BOOKS, isLoading } = useListBooksQuery()
  const series = useMemo(
    () => getSeriesProgressByUuid(books, uuid),
    [books, uuid],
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
  const { currentData, isError, isFetching } =
    serverApi.useGetSeriesCatalogQuery(
      focused && seriesServerUuid && serverUuid && username
        ? { serverUuid, username, seriesUuid: uuid }
        : skipToken,
      { refetchOnMountOrArgChange: true },
    )
  const catalog = isError ? undefined : currentData
  const catalogBooks = catalog?.status === "found" ? catalog.books : undefined
  const { rows, next, successor, furthestRead, summary } = useMemo(() => {
    const ownedRows: SeriesPageBook[] = (series?.books ?? []).map((book) => ({
      position:
        book.series.find((entry) => entry.uuid === uuid)?.position ?? null,
      book,
      entry: undefined,
    }))
    if (!catalogBooks) {
      return {
        rows: ownedRows,
        next: ownedRows.find(({ book }) => book === series?.next),
        successor: undefined,
        furthestRead: series?.furthestRead ?? null,
        summary: series ? seriesCardLabel(series) : null,
      }
    }

    const byUuid = new Map(series?.books.map((book) => [book.uuid, book]))
    // Catalog positions only: the library may number the series differently.
    let furthestRead: number | null = null
    let furthestStarted: number | null = null
    const catalogRows = catalogBooks.map((entry) => {
      const book = entry.bookUuid ? byUuid.get(entry.bookUuid) : undefined
      if (entry.bookUuid) byUuid.delete(entry.bookUuid)
      const started =
        book?.status?.name === "Reading" ||
        (book?.position?.locator.locations?.totalProgression ?? 0) > 0
      if (book?.status?.name === "Read") {
        furthestRead = Math.max(furthestRead ?? -Infinity, entry.position)
      } else if (started) {
        furthestStarted = Math.max(furthestStarted ?? -Infinity, entry.position)
      }
      return { entry, book, position: entry.position }
    })
    // A book in progress past the last finished one is the current book.
    const current =
      furthestStarted !== null &&
      (furthestRead === null || furthestStarted > furthestRead)
        ? catalogRows.find(({ position }) => position === furthestStarted)
        : undefined
    const remaining = catalogRows.filter(
      ({ position, entry }) =>
        (current
          ? position >= current.position
          : furthestRead === null || position > furthestRead) &&
        (entry.released || entry.bookUuid !== null),
    )
    const [next] = remaining
    const lastOwned = catalogRows.findLast(({ entry }) => entry.bookUuid)
    const successor =
      lastOwned &&
      catalogRows.find(({ position }) => position > lastOwned.position)
    return {
      rows: [
        ...catalogRows,
        ...ownedRows.filter(({ book }) => book && byUuid.has(book.uuid)),
      ].sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity)),
      next,
      successor:
        successor && lastOwned?.entry.bookUuid
          ? { row: successor, source: lastOwned.entry.bookUuid }
          : undefined,
      furthestRead,
      summary:
        series?.state === "notStarted"
          ? seriesCardLabel(series)
          : !next
            ? "Caught up"
            : next.entry.requestUuid && !next.entry.bookUuid
              ? `#${next.position} requested`
              : next.entry.bookUuid
                ? `${remaining.length} left`
                : `#${next.position} not in your library`,
    }
  }, [catalogBooks, series, uuid])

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
            {summary && (
              <Text className="text-primary font-semibold">{summary}</Text>
            )}
            {series && (
              <Text className="text-muted-foreground text-sm">
                {series.owned} {series.owned === 1 ? "book" : "books"} owned
                {furthestRead === null
                  ? ""
                  : ` · Read through #${furthestRead}`}
              </Text>
            )}
            {next && (
              <SeriesCatalogRow
                item={next}
                seriesUuid={uuid}
                serverUuid={serverUuid}
                requestsEnabled={requestsEnabled}
                successorSource={
                  successor && successor.row === next
                    ? successor.source
                    : undefined
                }
                next
                featured
              />
            )}
            {isFetching && !catalog && (
              <View className="flex-row items-center gap-2">
                <ActivityIndicator size="small" />
                <Text className="text-muted-foreground text-sm">
                  Looking up series…
                </Text>
              </View>
            )}
            {catalog?.status === "not_found" && (
              <>
                <Text className="text-muted-foreground text-sm">
                  The catalog doesn’t list this series.
                </Text>
                {series && (
                  <SeriesRequestActions seriesUuid={uuid} series={series} />
                )}
              </>
            )}
            {series && series.behind.length > 0 && (
              <View className="items-start gap-2">
                <Text className="text-muted-foreground text-sm">
                  {series.behind.length} earlier{" "}
                  {series.behind.length === 1 ? "book is" : "books are"} not
                  marked read. They do not affect what is next.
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
            successorSource={
              successor && successor.row === item ? successor.source : undefined
            }
            next={next === item}
            behind={!!item.book && !!series?.behind.includes(item.book)}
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
