import { skipToken } from "@reduxjs/toolkit/query"
import { Link } from "expo-router"
import { useMemo, useState } from "react"
import {
  Platform,
  TouchableOpacity,
  View,
  type ViewStyle,
  useWindowDimensions,
} from "react-native"
import { Gesture, GestureDetector } from "react-native-gesture-handler"
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated"
import { scheduleOnRN } from "react-native-worklets"

import { playerTrackChanged } from "@/store/actions"
import {
  buildTimeline,
  playbackWindow,
  seekTarget,
} from "@/store/audioTimeline"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import { useGetBookQuery } from "@/store/localApi"
import {
  formatTime,
  getCurrentTrackIndex,
  getTracks,
  getCurrentlyPlayingBookUuid,
  getCurrentlyPlayingFormat,
  getPlaybackRate,
  getPosition,
} from "@/store/selectors/bookshelfSelectors"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"

import { AudiobookCover } from "./AudiobookCover"
import { PlayPause } from "./PlayPause"
import { ProgressBar } from "./ProgressBar"
import { Text } from "./ui/text"

export function MiniPlayerWidget() {
  const position = useAppSelector(getPosition)
  const tracks = useAppSelector(getTracks)
  const track = useAppSelector(getCurrentTrackIndex)
  const rate = useAppSelector(getPlaybackRate)

  const dimensions = useWindowDimensions()

  const dispatch = useAppDispatch()
  const [progressBarHeight, setProgressBarHeight] = useState(0)
  const [preview, setPreview] = useState<number | null>(null)
  const bookUuid = useAppSelector(getCurrentlyPlayingBookUuid)
  const format = useAppSelector(getCurrentlyPlayingFormat)
  const { currentData: book } = useGetBookQuery(
    bookUuid ? { uuid: bookUuid } : skipToken,
  )
  const toc =
    format === "audiobook"
      ? book?.audiobook?.manifest?.toc
      : book?.readaloud?.audioManifest?.toc
  const timeline = useMemo(() => buildTimeline(tracks, toc), [tracks, toc])
  const chapter = playbackWindow(timeline, track, position)
  const formattedProgress = `${chapter.label} · ${formatTime(Math.max(0, chapter.duration - (preview ?? chapter.elapsed)), rate)} left`
  function seek(seconds: number) {
    const target = seekTarget(timeline, seconds)
    if (target) dispatch(playerTrackChanged(target))
  }

  function onPanEnd() {
    dispatch(bookshelfSlice.actions.miniPlayerWidgetSwiped())
    translateX.set(0)
  }

  const translateX = useSharedValue(0)

  const panGesture = Gesture.Pan()
    .onUpdate((event) => {
      "worklet"

      translateX.set(event.translationX)
    })
    .onEnd((event) => {
      "worklet"

      if (Math.abs(event.translationX) > dimensions.width * 0.25) {
        translateX.value = withTiming(
          dimensions.width * (event.translationX < 1 ? -2 : 2),
          {
            duration: 1200,
            easing: Easing.out(Easing.quad),
          },
        )
        scheduleOnRN(onPanEnd)
      } else {
        translateX.value = withTiming(0, {
          duration: 150,
          easing: Easing.out(Easing.quad),
        })
      }
    })

  const widgetAnimatedStyle = useAnimatedStyle((): ViewStyle => ({
    transform: [{ translateX: translateX.value }],
  }))

  if (format === "ebook") return null

  if (!bookUuid) return null

  return (
    <Animated.View
      className="mb-safe-offset-2 right-safe-or-3 left-safe-or-3 absolute bottom-0 z-90 rounded-lg"
      style={widgetAnimatedStyle}
    >
      <View
        className={
          "bg-background shadow-foreground/50 ios:rounded-t-none rounded-lg shadow-sm"
        }
      >
        {book && (
          <View>
            <View
              onLayout={(event) => {
                const { height } = event.nativeEvent.layout
                setProgressBarHeight((currentHeight) =>
                  currentHeight === height ? currentHeight : height,
                )
              }}
              style={{
                transform: [
                  {
                    translateY: Platform.select({
                      ios: -progressBarHeight / 2 + 3,
                      default: -progressBarHeight / 3 + 3,
                    }),
                  },
                ],
                marginBottom: Platform.select({
                  ios: -progressBarHeight / 2 + 2,
                  default: undefined,
                }),
              }}
            >
              <ProgressBar
                accessibilityLabel={`${chapter.label} position`}
                start={0}
                stop={chapter.duration}
                progress={preview ?? chapter.elapsed}
                onProgressChange={(value) => seek(chapter.start + value)}
                onPreviewChange={setPreview}
              />
            </View>

            <GestureDetector gesture={panGesture}>
              <View className="mb-2 flex-row items-center gap-2 pr-3">
                <Link
                  href={{
                    pathname: "/listen/[uuid]",
                    params: { uuid: bookUuid, format },
                  }}
                  asChild
                >
                  <TouchableOpacity
                    accessibilityLabel={`Open audio player for ${book.title}`}
                    accessibilityRole="button"
                    className="min-w-0 flex-1 flex-row items-center gap-3 pl-3"
                  >
                    <View className="h-10 w-10">
                      <AudiobookCover book={book} style={{ borderRadius: 4 }} />
                    </View>
                    <View className="min-w-0 flex-1">
                      <Text numberOfLines={1} className="text-sm">
                        {book.title}
                      </Text>
                      <Text numberOfLines={2} className="text-sm">
                        {formattedProgress}
                      </Text>
                    </View>
                  </TouchableOpacity>
                </Link>
                <PlayPause />
              </View>
            </GestureDetector>
          </View>
        )}
      </View>
    </Animated.View>
  )
}
