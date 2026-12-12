import { skipToken } from "@reduxjs/toolkit/query"
import { Redirect, router, useLocalSearchParams } from "expo-router"
import { StatusBar, useVerticalBarEdgeIOS } from "expo-status-bar"
import {
  ChevronDown,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
} from "lucide-react-native"
import { useEffect, useMemo, useState } from "react"
import {
  ScrollView,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { AudiobookCover } from "@/components/AudiobookCover"
import { BookOpenRecovery } from "@/components/BookOpenRecovery"
import { FinishPrompt } from "@/components/FinishPrompt"
import { LoadingView } from "@/components/LoadingView"
import { PlayPause } from "@/components/PlayPause"
import { ProgressBar } from "@/components/ProgressBar"
import { Toolbar } from "@/components/Toolbar"
import { NavigationReturnControl } from "@/components/toolbarItems/navigation/NavigationReturnControl"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { PortalHost } from "@/components/ui/portal-context"
import { Text } from "@/components/ui/text"
import {
  useClosePassageOnUnmount,
  usePassageNavigation,
} from "@/hooks/usePassageSurface"
import { useBookOpen } from "@/hooks/useBookOpen"
import { useRememberReadingSession } from "@/hooks/useReadingSession"
import { useSpansFold } from "@/lib/pose"
import { cn } from "@/lib/utils"
import {
  Storyteller,
  areLocatorsEqual,
  getAudiobookLocatorPosition,
} from "@/modules/readium"
import { type StorytellerTrack } from "@/modules/readium/src/Readium.types"
import { playerTrackChanged } from "@/store/actions"
import {
  buildTimeline,
  playbackWindow,
  seekTarget,
} from "@/store/audioTimeline"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import { useGetBookBookmarksQuery, useGetBookQuery } from "@/store/localApi"
import {
  formatTime,
  getCurrentTrackIndex,
  formatTimeHuman,
  getIsAudioLoading,
  getPlaybackRate,
  getPosition,
  getTracks,
} from "@/store/selectors/bookshelfSelectors"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { isMoving } from "@/store/slices/passageSlice"
import { type UUID } from "@/uuid"

const ACTIVE_AUDIO_BOOKMARK_WINDOW_SECONDS = 2

/** The air the cover keeps around itself, which the measured square gives back. */
const coverMargin = 16

function getTrackStartPositions(tracks: StorytellerTrack[]) {
  const positions: Record<string, number> = {}
  let startPosition = 0

  for (const track of tracks) {
    positions[track.relativeUri] = startPosition
    startPosition += track.duration
  }

  return positions
}

export default function PlayerScreen() {
  const { uuid, format = "readaloud" } = useLocalSearchParams() as {
    uuid: UUID
    format?: "readaloud" | "ebook" | "audiobook"
  }
  if (format === "ebook")
    return (
      <Redirect href={{ pathname: "/read/[uuid]", params: { uuid, format } }} />
    )
  return <Player key={`${uuid}:${format}`} uuid={uuid} format={format} />
}

function Player({
  uuid,
  format,
}: {
  uuid: UUID
  format: "audiobook" | "readaloud"
}) {
  const open = useBookOpen(uuid, format)
  const { height, width } = useWindowDimensions()
  const compact = height < 510
  const passageContext = { bookUuid: uuid, format, surface: "audio" as const }
  const navigation = usePassageNavigation(passageContext)
  const moving = isMoving(navigation?.move)
  useClosePassageOnUnmount(passageContext)

  const { data: book } = useGetBookQuery(uuid ? { uuid } : skipToken)
  const { data: bookmarks } = useGetBookBookmarksQuery(
    uuid ? { bookUuid: uuid } : skipToken,
  )
  const locator = book?.position?.locator

  const dispatch = useAppDispatch()
  const isLoading = useAppSelector(getIsAudioLoading)
  const playerReadyForBook = useAppSelector(
    ({ bookshelf }) =>
      bookshelf.currentlyPlayingBookUuid === uuid &&
      bookshelf.currentlyPlayingFormat === format &&
      bookshelf.tracks.length > 0,
  )
  useRememberReadingSession(
    open.phase === "ready" &&
      !isLoading &&
      playerReadyForBook &&
      book?.[format]?.downloadStatus === "DOWNLOADED"
      ? { bookUuid: uuid, mode: "listening", format }
      : null,
  )
  const position = useAppSelector(getPosition)
  const rate = useAppSelector(getPlaybackRate)
  const [wholeBook, setWholeBook] = useState(false)
  const [preview, setPreview] = useState<number | null>(null)

  const insets = useSafeAreaInsets()
  const railEdge = useVerticalBarEdgeIOS()
  const railWidth =
    railEdge === "leading"
      ? insets.left
      : railEdge === "trailing"
        ? insets.right
        : 0
  const rail = railEdge !== null && railWidth > 0

  const [coverRegion, setCoverRegion] = useState({ height: 0, width: 0 })
  const coverSize = Math.max(
    0,
    Math.min(coverRegion.height, coverRegion.width) - coverMargin * 2,
  )

  const spansFold = useSpansFold()

  useEffect(() => {
    dispatch(
      bookshelfSlice.actions.playbackSpeedContextChanged({
        context: "listening",
      }),
    )
  }, [dispatch])

  const tracks = useAppSelector(getTracks)
  const currentTrackIndex = useAppSelector(getCurrentTrackIndex)

  const trackStartPositions = useMemo(() => {
    return getTrackStartPositions(tracks)
  }, [tracks])

  const audioBookmarkPositions = useMemo(() => {
    if (!bookmarks || format !== "audiobook") return []

    return bookmarks.flatMap((bookmark) => {
      const bookmarkTrackStart = trackStartPositions[bookmark.locator.href]
      if (bookmarkTrackStart === undefined) return []

      return [
        {
          audioPosition:
            bookmarkTrackStart + getAudiobookLocatorPosition(bookmark.locator),
          bookmark,
        },
      ]
    })
  }, [bookmarks, format, trackStartPositions])

  const activeBookmarks = useMemo(() => {
    if (!bookmarks) return []

    if (format === "audiobook") {
      const currentTrack = tracks[currentTrackIndex]
      if (!currentTrack) return []

      const currentTrackStart = trackStartPositions[currentTrack.relativeUri]
      if (currentTrackStart === undefined) return []

      const currentAudioPosition = currentTrackStart + position
      const minPosition =
        currentAudioPosition - ACTIVE_AUDIO_BOOKMARK_WINDOW_SECONDS
      const maxPosition =
        currentAudioPosition + ACTIVE_AUDIO_BOOKMARK_WINDOW_SECONDS

      const activeAudioBookmarks = []
      for (const bookmarkPosition of audioBookmarkPositions) {
        if (
          bookmarkPosition.audioPosition >= minPosition &&
          bookmarkPosition.audioPosition <= maxPosition
        ) {
          activeAudioBookmarks.push(bookmarkPosition.bookmark)
        }
      }

      return activeAudioBookmarks
    }

    return locator
      ? bookmarks.filter((bookmark) =>
          areLocatorsEqual(bookmark.locator, locator),
        )
      : []
  }, [
    bookmarks,
    audioBookmarkPositions,
    currentTrackIndex,
    format,
    locator,
    position,
    trackStartPositions,
    tracks,
  ])

  const toc =
    format === "audiobook"
      ? book?.audiobook?.manifest?.toc
      : book?.readaloud?.audioManifest?.toc
  const timeline = useMemo(() => buildTimeline(tracks, toc), [tracks, toc])
  const chapter = playbackWindow(timeline, currentTrackIndex, position)
  const duration = wholeBook ? timeline.duration : chapter.duration
  const elapsed = preview ?? (wholeBook ? chapter.absolute : chapter.elapsed)
  const next = timeline.chapters[chapter.index + 1]
  const unavailable = moving || !!navigation?.preview
  function seek(seconds: number) {
    if (unavailable) return
    const target = seekTarget(timeline, seconds)
    if (target) dispatch(playerTrackChanged(target))
  }
  if (open.phase === "failed")
    return (
      <BookOpenRecovery
        bookUuid={uuid}
        format={format}
        error={open.error}
        retry={open.retry}
      />
    )
  if (open.phase !== "ready" || !book || !playerReadyForBook || isLoading)
    return <LoadingView />

  return (
    <View className="android:pt-safe relative h-full flex-1">
      <StatusBar
        verticalBarBehaviorIOS={spansFold ? "disabled" : "automatic"}
      />
      <PortalHost>
        <View
          className={cn(
            rail
              ? "absolute top-0 bottom-0 z-3 mr-1 flex-col items-center justify-end pb-26"
              : "w-full flex-row items-center justify-between px-4 pt-3 pb-2",
          )}
          pointerEvents="box-none"
          style={{
            width: rail ? railWidth : undefined,
            ...(railEdge === "trailing" ? { right: 0 } : { left: 0 }),
          }}
        >
          <TouchableOpacity
            accessibilityLabel="Minimize player"
            accessibilityRole="button"
            className="size-11 items-center justify-center"
            onPress={() => {
              if (router.canGoBack()) router.back()
              else router.replace("/")
            }}
          >
            <Icon as={ChevronDown} size={24} />
          </TouchableOpacity>
          <Toolbar
            mode="audio"
            activeBookmarks={activeBookmarks}
            vertical={rail}
          />
        </View>

        <ScrollView
          className="pr-safe flex-1"
          contentContainerClassName="grow items-center pb-safe"
        >
          {!compact && (
            <View
              className="min-h-0 w-full flex-1 items-center justify-center pt-2"
              onLayout={({
                nativeEvent: {
                  layout: { height, width },
                },
              }) => setCoverRegion({ height, width })}
            >
              <View
                className="overflow-hidden rounded-xl"
                style={{ height: coverSize, width: coverSize }}
              >
                <AudiobookCover book={book} />
              </View>
            </View>
          )}
          <View className={cn("w-full px-6", !compact && "pt-4")}>
            <Text variant="h4" numberOfLines={compact ? 1 : 2}>
              {book.title}
            </Text>
            <Text numberOfLines={2}>{chapter.title}</Text>
            <Text className="text-muted-foreground text-sm">
              {chapter.label} ·{" "}
              {formatTimeHuman(
                Math.max(0, timeline.duration - chapter.absolute),
                rate,
              )}{" "}
              left in book
            </Text>
            <NavigationReturnControl {...passageContext} placement="player" />
          </View>
          <FinishPrompt bookUuid={uuid} placement="player" />
          <View className="w-full px-6 pt-2">
            <View className="flex-row items-center justify-between">
              <Button
                variant="ghost"
                accessibilityState={{ selected: !wholeBook }}
                onPress={() => setWholeBook(false)}
              >
                <Text
                  className={
                    wholeBook
                      ? "text-muted-foreground"
                      : "font-semibold underline"
                  }
                >
                  {timeline.unit}{" "}
                  {Math.round(
                    (chapter.elapsed / (chapter.duration || 1)) * 100,
                  )}
                  %
                </Text>
              </Button>
              <Button
                variant="ghost"
                accessibilityState={{ selected: wholeBook }}
                onPress={() => setWholeBook(true)}
              >
                <Text
                  className={
                    wholeBook
                      ? "font-semibold underline"
                      : "text-muted-foreground"
                  }
                >
                  Book{" "}
                  {Math.round(
                    (chapter.absolute / (timeline.duration || 1)) * 100,
                  )}
                  %
                </Text>
              </Button>
            </View>
            <ProgressBar
              accessibilityLabel={
                wholeBook ? "Book position" : `${timeline.unit} position`
              }
              start={0}
              stop={duration}
              progress={elapsed}
              onProgressChange={
                unavailable
                  ? undefined
                  : (value) => seek(value + (wholeBook ? 0 : chapter.start))
              }
              onPreviewChange={setPreview}
            />
            <View className="flex-row items-center justify-between">
              <Text className="text-xs font-bold">
                {formatTime(elapsed, rate)}
              </Text>
              <Text className="text-muted-foreground text-xs">
                {wholeBook ? "Book" : timeline.unit} · {rate}×
              </Text>
              <Text className="text-xs font-bold">
                −{formatTime(Math.max(0, duration - elapsed), rate)}
              </Text>
            </View>
          </View>
          <View
            className={cn(
              "w-full max-w-lg flex-row items-center justify-evenly pb-2",
              compact ? "mt-2" : "mt-5",
            )}
          >
            <Button
              accessibilityLabel={`Restart or previous ${timeline.unit.toLowerCase()}`}
              variant="ghost"
              size="icon"
              disabled={unavailable}
              onPress={() =>
                seek(
                  chapter.elapsed > 3
                    ? chapter.start
                    : (timeline.chapters[chapter.index - 1]?.start ?? 0),
                )
              }
            >
              <Icon as={SkipBack} size={30} />
            </Button>
            <Button
              accessibilityLabel="Rewind 15 seconds"
              variant="ghost"
              size="icon"
              disabled={unavailable}
              onPress={() => {
                Storyteller.seekBy(-15)
              }}
            >
              <Icon as={RotateCcw} size={32} />
            </Button>
            <PlayPause size={compact || width < 370 ? 48 : 64} />
            <Button
              accessibilityLabel="Forward 30 seconds"
              variant="ghost"
              disabled={unavailable}
              size="icon"
              onPress={() => {
                Storyteller.seekBy(30)
              }}
            >
              <Icon as={RotateCw} size={32} />
            </Button>
            <Button
              accessibilityLabel={`Next ${timeline.unit.toLowerCase()}`}
              variant="ghost"
              size="icon"
              disabled={unavailable || !next}
              onPress={() => {
                if (next) seek(next.start)
              }}
            >
              <Icon as={SkipForward} size={30} />
            </Button>
          </View>
        </ScrollView>
      </PortalHost>
    </View>
  )
}
