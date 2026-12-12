import { skipToken } from "@reduxjs/toolkit/query"
import { Trash2 } from "lucide-react-native"
import { useMemo } from "react"
import { View } from "react-native"
import { ScrollView } from "react-native-gesture-handler"
import Swipeable from "react-native-gesture-handler/ReanimatedSwipeable"

import { useReaderFormSheetScrollPaddingBottom } from "@/components/toolbarItems/readerFormSheetLayout"
import { Stack } from "@/components/ui/Stack"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { getHrefChapterTitle, positionToPageCount } from "@/links"
import { getAudiobookLocatorDetails } from "@/modules/readium"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import {
  useDeleteBookmarksMutation,
  useGetBookBookmarksQuery,
  useGetBookPositionsQuery,
  useGetBookQuery,
} from "@/store/localApi"
import {
  formatTime,
  getCurrentlyPlayingFormat,
} from "@/store/selectors/bookshelfSelectors"
import { passageSlice } from "@/store/slices/passageSlice"
import { type UUID } from "@/uuid"

import { getReaderBookPage } from "./readerPageNumber"

interface Props {
  surface?: "text" | "audio" | undefined
  bookUuid?: UUID | undefined
  format?: "readaloud" | "ebook" | "audiobook" | undefined
  onClose?: () => void
}

export function Bookmarks({
  bookUuid: bookUuidProp,
  format: formatProp,
  onClose,
  surface = "text",
}: Props) {
  const selectedFormat = useAppSelector(getCurrentlyPlayingFormat)
  const bookUuid = bookUuidProp
  const format = formatProp ?? selectedFormat
  const paddingBottom = useReaderFormSheetScrollPaddingBottom()
  const dispatch = useAppDispatch()
  const { data: bookmarks } = useGetBookBookmarksQuery(
    bookUuid ? { bookUuid } : skipToken,
  )
  const { data: book } = useGetBookQuery(
    bookUuid ? { uuid: bookUuid } : skipToken,
  )
  const [deleteBookmarks] = useDeleteBookmarksMutation()

  const sortedBookmarks = useMemo(() => {
    return [...(bookmarks ?? [])].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    )
  }, [bookmarks])

  const toc =
    format === "readaloud"
      ? book?.readaloud?.epubManifest?.toc
      : format === "ebook"
        ? book?.ebook?.manifest?.toc
        : undefined

  const bookmarkTitles = useMemo(() => {
    return sortedBookmarks.map((bookmark) => {
      return (
        (toc ? getHrefChapterTitle(bookmark.locator.href, toc) : null) ??
        bookmark.locator.title ??
        "Untitled chapter"
      )
    })
  }, [sortedBookmarks, toc])

  const { data: positions } = useGetBookPositionsQuery(
    bookUuid && (format === "readaloud" || format === "ebook")
      ? { bookUuid, format }
      : skipToken,
  )

  const bookmarkPages = useMemo(() => {
    return sortedBookmarks.map(({ locator }) => {
      const page = getReaderBookPage(locator, positions?.length ?? 0)
      if (page !== undefined || !positions?.length) return page

      // Older bookmarks can have only a resource-local progression.
      const progression = locator.locations?.progression
      if (progression === undefined) return undefined
      const chapterPositions = positions.filter(
        (position) => position.href === locator.href,
      )
      if (!chapterPositions.length) return undefined
      const index = chapterPositions.findIndex(
        (position) => (position.locations?.progression ?? 0) >= progression,
      )
      return positionToPageCount(
        index === -1 ? chapterPositions.length : index + 1,
      )
    })
  }, [positions, sortedBookmarks])

  const audiobookBookmarkDetails = useMemo(() => {
    if (format !== "audiobook") return []

    return sortedBookmarks.map((bookmark) =>
      getAudiobookLocatorDetails(bookmark.locator, book?.audiobook?.manifest),
    )
  }, [book?.audiobook?.manifest, format, sortedBookmarks])

  const audiobookBookmarkTimestamps = useMemo(() => {
    if (format !== "audiobook") return []

    return (
      audiobookBookmarkDetails.map((details) =>
        formatTime(details.timestamp),
      ) ?? []
    )
  }, [audiobookBookmarkDetails, format])

  if (!bookmarks || !bookUuid) return null

  if (!bookmarks.length) {
    return (
      <Stack className="flex-1 items-center justify-center px-8 py-12">
        <Text className="text-muted-foreground text-center">
          No bookmarks yet! Try adding some by pressing the bookmark icon in the
          toolbar.
        </Text>
      </Stack>
    )
  }

  return (
    <ScrollView
      className="flex-1"
      contentContainerClassName="px-2 pt-2"
      contentContainerStyle={{ paddingBottom }}
    >
      {sortedBookmarks.map((bookmark, index) => (
        <Swipeable
          key={bookmark.uuid}
          renderRightActions={() => (
            <Button
              className="align-center h-full w-20 justify-center bg-red-500 sm:h-full sm:w-20"
              variant="destructive"
              accessibilityLabel="Delete bookmark"
              onPress={() => {
                deleteBookmarks({
                  bookUuid: bookmark.bookUuid,
                  bookmarkUuids: [bookmark.uuid],
                })
              }}
            >
              <Icon as={Trash2} size={24} className="text-white" />
            </Button>
          )}
        >
          <View className="bg-background flex-row items-center py-0.5">
            <Button
              onPress={() => {
                if (!format || !book?.position) return
                dispatch(
                  passageSlice.actions.jump({
                    bookUuid,
                    format,
                    surface,
                    purpose: "reference",
                    origin: book.position.locator,
                    target: { locator: bookmark.locator },
                  }),
                )
                onClose?.()
              }}
              variant="ghost"
              className="active:bg-secondary h-auto min-w-0 flex-1 flex-col items-start rounded-md border border-transparent px-3 py-3 sm:h-auto"
            >
              {format === "audiobook" ? (
                <>
                  <Text className="text-sm font-bold">
                    {audiobookBookmarkDetails[index]?.title}
                  </Text>
                  <Text className="mt-2 text-xs">
                    Timestamp {audiobookBookmarkTimestamps[index]}
                  </Text>
                </>
              ) : (
                <>
                  <Text className="text-sm font-bold">
                    {bookmarkTitles[index]}
                  </Text>
                  {bookmarkPages[index] !== undefined && (
                    <Text className="mt-2 text-xs">
                      Page {bookmarkPages[index]}
                    </Text>
                  )}
                </>
              )}
            </Button>
            <Button
              variant="ghost"
              accessibilityLabel={`Delete bookmark for ${audiobookBookmarkDetails[index]?.title ?? bookmarkTitles[index]}`}
              className="h-12 w-12 p-0"
              onPress={() => {
                void deleteBookmarks({
                  bookUuid,
                  bookmarkUuids: [bookmark.uuid],
                })
              }}
            >
              <Icon as={Trash2} size={18} className="text-muted-foreground" />
            </Button>
          </View>
        </Swipeable>
      ))}
    </ScrollView>
  )
}
