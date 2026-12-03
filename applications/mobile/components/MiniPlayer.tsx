import { FastForward, Rewind } from "lucide-react-native"
import { useMemo, useRef } from "react"
import { TouchableOpacity, View } from "react-native"

import { type BookWithRelations } from "@/database/books"
import { cn } from "@/lib/utils"
import { getHrefChapterTitle, positionToPageCount } from "@/links"
import {
  bookDetailPressed,
  miniPlayerSliderChapterPositionChanged,
  nextFragmentPressed,
  playerPositionSeeked,
  previousFragmentPressed,
} from "@/store/actions"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import {
  useGetBookPositionsQuery,
  useGetBookPreferencesQuery,
} from "@/store/localApi"
import {
  formatTimeHuman,
  getBookDuration,
  getBookPosition,
  getCurrentTrackDuration,
  getCurrentTrackIndex,
  getPlaybackRate,
  getPosition,
  getTrackCount,
} from "@/store/selectors/bookshelfSelectors"

import { AudiobookCover } from "./AudiobookCover"
import { EbookCover } from "./EbookCover"
import { bookProgressFraction, formatBookPercent } from "./miniPlayerProgress"
import { PlayPause } from "./PlayPause"
import { ProgressBar } from "./ProgressBar"
import { SleepTimerItem } from "./toolbarItems/SleepTimerItem"
import { SpeedItem } from "./toolbarItems/SpeedItem"
import { HideableView } from "./ui/HideableView"
import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
import { Text } from "./ui/text"

type Props = {
  book: BookWithRelations
  format: "ebook" | "readaloud"
  hidden: boolean
  floatingToolbar: boolean
}

export function MiniPlayer({ book, format, hidden, floatingToolbar }: Props) {
  const locator = book.position?.locator
  const { data: bookPrefs } = useGetBookPreferencesQuery({ uuid: book.uuid })
  const position = useAppSelector(getPosition)
  const bookPosition = useAppSelector(getBookPosition)
  const bookDuration = useAppSelector(getBookDuration)
  const currentTrackIndex = useAppSelector(getCurrentTrackIndex)
  const trackCount = useAppSelector(getTrackCount)
  const trackDuration = useAppSelector(getCurrentTrackDuration)

  const rate = useAppSelector(getPlaybackRate)

  const trackPositionRef = useRef(position)
  trackPositionRef.current = position

  const dispatch = useAppDispatch()

  const manifest =
    format === "readaloud" ? book.readaloud?.epubManifest : book.ebook?.manifest
  const { data: positions } = useGetBookPositionsQuery({
    bookUuid: book.uuid,
    format,
  })

  const chapterTitle = useMemo(() => {
    if (!manifest?.toc) return null
    if (!locator?.href) return null

    return getHrefChapterTitle(locator.href, manifest.toc)
  }, [manifest?.toc, locator?.href])

  const chapterPositions = useMemo(() => {
    return (
      positions?.filter((position) => position.href === locator?.href) ?? []
    )
  }, [positions, locator?.href])

  const scope = bookPrefs?.detailView?.scope === "book" ? "book" : "chapter"
  const bookFraction = bookProgressFraction(
    locator?.locations?.totalProgression,
  )

  // Chapter scope only: the bar covers the current track or chapter. In book
  // scope the bar shows bookFraction, the same number as the percentage.
  const chapterProgress = useMemo(() => {
    if (bookPrefs?.detailView?.mode === "audio") return position
    const chapterPosition = chapterPositions.findIndex(
      (position) =>
        (position.locations?.progression ?? 0) >=
        (locator?.locations?.progression ?? 0),
    )

    return chapterPosition === -1
      ? chapterPositions.length
      : chapterPosition + 1
  }, [
    bookPrefs?.detailView?.mode,
    chapterPositions,
    locator?.locations?.progression,
    position,
  ])

  const { title, formattedProgress } = useMemo(() => {
    if (bookPrefs?.detailView?.mode === "audio") {
      if (bookPrefs.detailView.scope === "book") {
        return {
          title: book.title,
          formattedProgress: `${formatTimeHuman(bookDuration - bookPosition, rate)} left`,
        }
      }
      return {
        title: `Track ${currentTrackIndex + 1} of ${trackCount}`,
        formattedProgress: `${formatTimeHuman(trackDuration - position, rate)} left`,
      }
    }
    if (bookPrefs?.detailView?.scope === "book") {
      const position =
        locator?.locations?.position ??
        (positions?.findIndex(
          (position) =>
            (position.locations?.totalProgression ?? 0) >=
            (locator?.locations?.totalProgression ?? 0),
        ) ?? 0) + 1
      return {
        title: book.title,
        formattedProgress: `pg. ${positionToPageCount(position) || 1} / ${positionToPageCount(positions?.length ?? 0)}`,
      }
    }
    const chapterPosition = chapterPositions.findIndex(
      (position) =>
        (position.locations?.progression ?? 0) >=
        (locator?.locations?.progression ?? 0),
    )

    return {
      // Front matter before the first contents entry has no chapter title
      title: chapterTitle ?? book.title,
      formattedProgress: `pg. ${positionToPageCount(chapterPosition === -1 ? chapterPositions.length : chapterPosition + 1) || 1} / ${positionToPageCount(chapterPositions.length)}`,
    }
  }, [
    bookPrefs?.detailView?.mode,
    bookPrefs?.detailView?.scope,
    chapterPositions,
    chapterTitle,
    currentTrackIndex,
    trackCount,
    trackDuration,
    position,
    bookPosition,
    rate,
    book.title,
    bookDuration,
    locator?.locations?.position,
    locator?.locations?.totalProgression,
    locator?.locations?.progression,
    positions,
  ])

  const chapterStart = bookPrefs?.detailView?.mode === "audio" ? 0 : 1
  const chapterEnd =
    bookPrefs?.detailView?.mode === "audio"
      ? trackDuration
      : chapterPositions.length

  return (
    bookPrefs && (
      <View>
        <HideableView
          hidden={hidden}
          className={cn(
            "ios:pb-[max(calc(env(safe-area-inset-bottom)_-_--spacing(4)),--spacing(2))] android:pb-2 z-3 px-safe-or-3",
            {
              "bg-background border-t-foreground ios:bottom-0 android:bottom-safe absolute right-0 left-0 border-t":
                floatingToolbar,
              "android:mb-safe-or-2": !floatingToolbar,
            },
          )}
        >
          <View className="-mr-3 flex-row items-center gap-0">
            <ProgressBar
              accessibilityLabel="Mini player progress"
              className="grow"
              // In percent, not a 0-1 fraction: Android reads the range as
              // whole numbers, so TalkBack would say 0% until the end
              start={scope === "book" ? 0 : chapterStart}
              stop={scope === "book" ? 100 : chapterEnd}
              progress={scope === "book" ? bookFraction * 100 : chapterProgress}
              onProgressChange={
                scope === "book"
                  ? undefined
                  : (value) => {
                      if (bookPrefs?.detailView?.mode === "audio") {
                        dispatch(playerPositionSeeked({ progress: value }))
                      } else {
                        const nextLocator = chapterPositions[value - 1]
                        if (nextLocator === undefined) return
                        dispatch(
                          miniPlayerSliderChapterPositionChanged({
                            bookUuid: book.uuid,
                            locator: nextLocator,
                            timestamp: Date.now(),
                          }),
                        )
                      }
                    }
              }
            />
            {format !== "ebook" && (
              <>
                <Button
                  accessibilityLabel="Previous section"
                  variant="ghost"
                  size="icon"
                  className="h-10 w-12 sm:h-9 sm:w-11"
                  onPress={() => {
                    dispatch(previousFragmentPressed())
                  }}
                >
                  <Icon as={Rewind} size={20} />
                </Button>
                {/* Every control in both rows takes the same column width,
                    so speed and sleep timer sit under play and next. */}
                <View className="w-12 items-center sm:w-11">
                  <PlayPause automaticRewind={false} tonal />
                </View>
                <Button
                  accessibilityLabel="Next section"
                  variant="ghost"
                  size="icon"
                  className="h-10 w-12 sm:h-9 sm:w-11"
                  onPress={() => {
                    dispatch(nextFragmentPressed())
                  }}
                >
                  <Icon as={FastForward} size={20} />
                </Button>
              </>
            )}
          </View>

          <View className="flex-row items-center gap-2">
            <TouchableOpacity
              accessibilityLabel={`Open details for ${title}`}
              accessibilityRole="button"
              className="w-10 shrink-0 p-0"
              onPress={() => {
                dispatch(bookDetailPressed({ bookUuid: book.uuid, format }))
              }}
            >
              <View
                className={cn(
                  "m-auto h-10 overflow-hidden rounded-sm",
                  bookPrefs.detailView?.mode === "audio" ? "w-10" : "w-[26px]",
                )}
              >
                {bookPrefs.detailView?.mode === "audio" ? (
                  <AudiobookCover book={book} />
                ) : (
                  <EbookCover book={book} />
                )}
              </View>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityLabel={`Open details for ${title}`}
              accessibilityRole="button"
              className="min-w-0 flex-1 flex-col items-stretch"
              onPress={() => {
                dispatch(bookDetailPressed({ bookUuid: book.uuid, format }))
              }}
            >
              <Text
                maxFontSizeMultiplier={1.25}
                numberOfLines={1}
                className="text-sm"
              >
                {title}
              </Text>
              <Text
                maxFontSizeMultiplier={1.25}
                numberOfLines={1}
                className="text-sm"
              >
                {formattedProgress} · {formatBookPercent(bookFraction, scope)}
              </Text>
            </TouchableOpacity>
            {format === "readaloud" && (
              <View className="-mr-3 flex-row items-center">
                <SpeedItem />
                <SleepTimerItem />
              </View>
            )}
          </View>
        </HideableView>
      </View>
    )
  )
}
