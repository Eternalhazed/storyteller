import { skipToken } from "@reduxjs/toolkit/query"
import * as Haptics from "expo-haptics"
import { BookmarkCheck, BookmarkIcon } from "lucide-react-native"
import { useRef } from "react"
import { type ViewStyle } from "react-native"
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { type Bookmark } from "@/database/bookmarks"
import { logger } from "@/logger"
import { buildAudiobookLocator } from "@/modules/readium"
import { type EPUBViewRef } from "@/modules/readium/src/Readium.types"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import {
  localApi,
  useCreateBookmarkMutation,
  useDeleteBookmarksMutation,
  useGetBookQuery,
} from "@/store/localApi"
import {
  getCurrentTrack,
  getCurrentlyPlayingBookUuid,
  getCurrentlyPlayingFormat,
  getPosition,
  getTracks,
} from "@/store/selectors/bookshelfSelectors"
import { getReaderViewportLocator } from "@/store/slices/passageSlice"
import { randomUUID } from "@/uuid"

import { withNarrationPagePosition } from "./navigation/readerPageNumber"

const BOOKMARK_CONFIRMATION_SCALE = 1.15
const BOOKMARK_WIGGLE_DEGREES = 15
const BOOKMARK_SCALE_SPRING = {
  mass: 1.8,
  damping: 28,
  stiffness: 96,
  overshootClamping: false,
  restDisplacementThreshold: 0.001,
  restSpeedThreshold: 0.001,
}
const BOOKMARK_WIGGLE_SPRING = {
  mass: 0.6,
  damping: 5,
  stiffness: 110,
  overshootClamping: false,
  restDisplacementThreshold: 0.001,
  restSpeedThreshold: 0.001,
}

function triggerBookmarkPressHaptic() {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})
}

interface Props {
  activeBookmarks: Bookmark[]
  surface: "text" | "audio"
  readerBookmarkPage?: EPUBViewRef["getBookmarkPage"] | undefined
}

export function BookmarkItem({
  activeBookmarks,
  surface,
  readerBookmarkPage,
}: Props) {
  const dispatch = useAppDispatch()
  const bookUuid = useAppSelector(getCurrentlyPlayingBookUuid)
  const format = useAppSelector(getCurrentlyPlayingFormat)
  const { data: book } = useGetBookQuery(
    bookUuid ? { uuid: bookUuid } : skipToken,
  )
  const viewedLocator = useAppSelector(({ passage }) =>
    bookUuid && format
      ? getReaderViewportLocator(passage.navigation, {
          bookUuid,
          format,
          surface,
        })
      : undefined,
  )
  const [createBookmark] = useCreateBookmarkMutation()
  const [deleteBookmarks] = useDeleteBookmarksMutation()
  const bookmarkScale = useSharedValue(1)
  const bookmarkRotation = useSharedValue(0)
  const changingBookmark = useRef(false)

  const position = useAppSelector(getPosition)
  const currentTrack = useAppSelector(getCurrentTrack)
  const tracks = useAppSelector(getTracks)

  const buttonAnimatedStyle = useAnimatedStyle((): ViewStyle => ({
    transform: [{ scale: bookmarkScale.value }],
  }))
  const iconAnimatedStyle = useAnimatedStyle((): ViewStyle => ({
    transform: [{ rotate: `${bookmarkRotation.value}deg` }],
  }))

  if (!bookUuid) return null

  const isStandaloneAudiobook = format === "audiobook"

  const showActive = activeBookmarks.length > 0

  const runBookmarkConfirmationAnimation = () => {
    // oxlint-disable-next-line react-compiler/react-compiler -- this writes to shared values, not to a returned object
    bookmarkScale.value = BOOKMARK_CONFIRMATION_SCALE
    bookmarkScale.value = withSpring(1, BOOKMARK_SCALE_SPRING)
    bookmarkRotation.value = -BOOKMARK_WIGGLE_DEGREES
    bookmarkRotation.value = withSpring(0, BOOKMARK_WIGGLE_SPRING)
  }

  return (
    <Animated.View style={buttonAnimatedStyle}>
      <Button
        accessibilityLabel={showActive ? "Remove bookmark" : "Add bookmark"}
        className="items-center rounded"
        size="icon"
        variant="ghost"
        onPress={async () => {
          if (changingBookmark.current) return
          changingBookmark.current = true
          triggerBookmarkPressHaptic()
          try {
            const page = await readerBookmarkPage?.()
            if (readerBookmarkPage && !page) {
              logger.error("Could not determine the current bookmark page")
              return
            }
            const bookmarkUuids =
              page?.activeBookmarkIds ??
              activeBookmarks.map((bookmark) => bookmark.uuid)
            // The button can lag a page turn. Reconcile the icon from the
            // measurement without reversing the action the reader pressed.
            if (showActive) {
              if (bookmarkUuids.length > 0)
                await deleteBookmarks({ bookUuid, bookmarkUuids }).unwrap()
              return
            }
            if (bookmarkUuids.length > 0) return

            let locatorForCreate = page
              ? page.locator
              : isStandaloneAudiobook
                ? currentTrack &&
                  buildAudiobookLocator(tracks, currentTrack, position)
                : (viewedLocator ?? book?.position?.locator)
            if (!locatorForCreate) {
              logger.error("Could not determine a locator for a new bookmark")
              return
            }
            if (
              format === "readaloud" &&
              page?.narrationTotalProgression !== undefined
            ) {
              const positions = await dispatch(
                localApi.endpoints.getBookPositions.initiate(
                  { bookUuid, format },
                  { subscribe: false },
                ),
              ).unwrap()
              locatorForCreate = withNarrationPagePosition(
                locatorForCreate,
                page.narrationTotalProgression,
                positions?.length ?? 0,
              )
            }
            await createBookmark({
              uuid: randomUUID(),
              bookUuid,
              locator: locatorForCreate,
            }).unwrap()
            runBookmarkConfirmationAnimation()
          } catch (error) {
            logger.error(
              showActive
                ? "Could not remove bookmark"
                : "Could not add bookmark",
              error,
            )
          } finally {
            changingBookmark.current = false
          }
        }}
      >
        <Animated.View style={iconAnimatedStyle}>
          {showActive ? (
            <Icon as={BookmarkCheck} size={24} />
          ) : (
            <Icon as={BookmarkIcon} size={24} />
          )}
        </Animated.View>
      </Button>
    </Animated.View>
  )
}
