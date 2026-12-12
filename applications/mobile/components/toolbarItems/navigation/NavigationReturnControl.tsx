import AsyncStorage from "@react-native-async-storage/async-storage"
import { skipToken } from "@reduxjs/toolkit/query"
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Undo2Icon,
} from "lucide-react-native"
import { useEffect, useState } from "react"
import { Platform, View } from "react-native"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { logger } from "@/logger"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import { useGetBookPositionsQuery } from "@/store/localApi"
import { getIsPlaying } from "@/store/selectors/bookshelfSelectors"
import {
  type PassageContext,
  isMoving,
  passageSlice,
  samePassageContext,
} from "@/store/slices/passageSlice"

import { getReaderBookPage } from "./readerPageNumber"
import { PLAY_FROM_HERE_ACTION, describeReturnPill } from "./returnPill"

const PLAY_HERE_HINT_KEY = "storyteller.play-here-hint-seen"
const PLAY_HERE_HINT_MS = 8000

type Props = PassageContext & {
  placement: "reader" | "player" | "menu"
  onContinue?: () => void
  narrationLocator?: ReadiumLocator | undefined
  narrationDirection?: "ahead" | "behind" | null
  onPlayFromHere?: (() => void) | undefined
}

export function NavigationReturnControl({
  bookUuid,
  format,
  surface,
  placement,
  onContinue,
  narrationLocator,
  narrationDirection,
  onPlayFromHere,
}: Props) {
  const dispatch = useAppDispatch()
  const context = { bookUuid, format, surface }
  const nav = useAppSelector((state) => {
    const active = state.passage.navigation
    return active && samePassageContext(active.context, context) ? active : null
  })
  const narrationHeld = useAppSelector(
    ({ passage }) =>
      !!passage.narrationHold &&
      samePassageContext(passage.narrationHold, context),
  )
  const isPlaying = useAppSelector(getIsPlaying)
  const { data: positions } = useGetBookPositionsQuery(
    nav && surface === "text" && format !== "audiobook"
      ? { bookUuid, format }
      : skipToken,
  )

  const busy = isMoving(nav?.move)
  const remote = !!nav?.remote && !nav.preview && !nav.detached && !busy
  const showsPill =
    !!nav && placement !== "menu" && !busy && (nav.detached || !remote)
  const canPlayHere =
    !!onPlayFromHere && !!nav && (!!nav.detached || nav.preview)
  const [showHint, setShowHint] = useState(false)

  useEffect(() => {
    if (!showsPill || !canPlayHere) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    void AsyncStorage.getItem(PLAY_HERE_HINT_KEY)
      .then((seen) => {
        if (!active || seen !== null) return
        setShowHint(true)
        timer = setTimeout(() => setShowHint(false), PLAY_HERE_HINT_MS)
        return AsyncStorage.setItem(PLAY_HERE_HINT_KEY, "true")
      })
      .catch(() => {
        logger.error("Could not read or save the play-here hint")
      })
    return () => {
      active = false
      clearTimeout(timer)
      setShowHint(false)
    }
  }, [showsPill, canPlayHere])

  if (
    !nav ||
    (placement === "menu" &&
      (!nav.preview ||
        nav.move ||
        (surface === "text" &&
          format === "readaloud" &&
          Platform.OS === "android")))
  )
    return null
  const failed = nav.move?.state === "failed"
  const narrationProgress = narrationLocator?.locations?.totalProgression
  const viewedProgress = nav.viewport.locator.locations?.totalProgression
  const ahead = narrationDirection
    ? narrationDirection === "ahead"
    : narrationProgress !== undefined && viewedProgress !== undefined
      ? narrationProgress >= viewedProgress
      : (narrationLocator?.locations?.progression ?? 0) >=
        (nav.viewport.locator.locations?.progression ?? 0)
  const target =
    nav.detached ||
    nav.livePreview ||
    (nav.preview && surface === "text" && format === "readaloud" && isPlaying)
      ? "narration"
      : "place"
  const targetLocator =
    target === "narration" ? narrationLocator : nav.anchor.locator
  const pill = describeReturnPill({
    target,
    page:
      surface === "text"
        ? getReaderBookPage(targetLocator, positions?.length ?? 0)
        : undefined,
    fallback: targetLocator?.title,
    direction: ahead ? "ahead" : "behind",
    canPlayHere,
    narrationHeld,
  })

  function stepMatch(delta: number) {
    const search = nav?.search
    if (!nav || !search) return
    const index = search.index + delta
    const locator = search.matches[index]
    if (!locator) return
    dispatch(
      passageSlice.actions.jump({
        ...context,
        purpose: "reference",
        origin: nav.anchor.locator,
        target: { locator },
        markMention: true,
        search: { matches: search.matches, index },
      }),
    )
  }

  if (placement === "menu") {
    return (
      <View className="self-end px-1">
        <Button
          className="h-auto min-h-12"
          variant="ghost"
          onPress={() => {
            dispatch(passageSlice.actions.command(context, "continue"))
            onContinue?.()
          }}
        >
          <Text className="text-sm font-semibold">Continue here</Text>
        </Button>
      </View>
    )
  }

  if (busy) {
    return (
      <Text
        accessibilityLiveRegion="polite"
        className="bg-background text-foreground self-end rounded-full px-3 py-2 text-sm"
      >
        {nav.move?.purpose === "play-here"
          ? "Starting narration here…"
          : nav.move?.purpose === "continue"
            ? "Saving your place…"
            : "Moving to passage…"}
      </Text>
    )
  }

  return (
    <View
      className={
        placement === "reader"
          ? "bg-background border-border max-w-full items-end self-end rounded-2xl border p-1 shadow-sm"
          : "max-w-full items-end gap-2 self-end"
      }
    >
      {failed && (
        <View className="bg-background rounded-2xl px-3 pt-2">
          <Text accessibilityLiveRegion="polite" className="text-sm">
            {nav.move?.purpose === "play-here"
              ? "Couldn’t start narration here."
              : "Couldn’t open or save that passage."}
          </Text>
          <Button
            variant="ghost"
            className="h-auto min-h-12"
            onPress={() =>
              dispatch(passageSlice.actions.command(context, "retry"))
            }
          >
            <Text>Try again</Text>
          </Button>
        </View>
      )}
      {remote && (
        <View className="bg-background rounded-2xl px-2">
          <Text accessibilityLiveRegion="polite" className="px-1 pt-2 text-sm">
            Other device has a newer position.
          </Text>
          <View className="flex-row flex-wrap">
            <Button
              variant="ghost"
              className="h-auto min-h-12"
              onPress={() =>
                dispatch(passageSlice.actions.command(context, "remote"))
              }
            >
              <Text>Use synced position</Text>
            </Button>
            <Button
              variant="ghost"
              className="h-auto min-h-12"
              onPress={() =>
                dispatch(passageSlice.actions.command(context, "keep"))
              }
            >
              <Text>Stay here</Text>
            </Button>
          </View>
        </View>
      )}
      {showHint && !nav.search && (
        <Text
          accessibilityLiveRegion="polite"
          className="bg-background text-foreground rounded-full px-3 py-1 text-xs"
        >
          Double-tap a sentence to play from there.
        </Text>
      )}
      {nav.preview && nav.search && !failed && (
        <View className="bg-background flex-row items-center rounded-full px-1">
          <Button
            variant="ghost"
            className="h-12 w-12 p-0"
            accessibilityLabel="Previous match"
            disabled={nav.search.index === 0}
            onPress={() => stepMatch(-1)}
          >
            <Icon as={ChevronLeft} size={20} />
          </Button>
          <Text accessibilityLiveRegion="polite" className="text-sm">
            {nav.search.index + 1} of {nav.search.matches.length}
          </Text>
          <Button
            variant="ghost"
            className="h-12 w-12 p-0"
            accessibilityLabel="Next match"
            disabled={nav.search.index + 1 === nav.search.matches.length}
            onPress={() => stepMatch(1)}
          >
            <Icon as={ChevronRight} size={20} />
          </Button>
        </View>
      )}
      {showsPill && (
        // The page's own background keeps text underneath from showing
        // through the tonal wash, so the pill reads in every reader theme.
        <View className="flex-row flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            accessibilityLabel={pill.accessibilityLabel}
            accessibilityActions={pill.accessibilityActions}
            onAccessibilityAction={({ nativeEvent }) => {
              if (nativeEvent.actionName === PLAY_FROM_HERE_ACTION) {
                onPlayFromHere?.()
              }
            }}
            disabled={pill.disabled}
            className="bg-background h-auto min-h-12 gap-1.5 rounded-full px-4"
            onPress={() =>
              dispatch(
                passageSlice.actions.command(
                  context,
                  target === "narration" ? "reveal-narration" : "return",
                ),
              )
            }
          >
            <Icon as={Undo2Icon} size={16} className="text-foreground" />
            <Text className="text-foreground text-sm font-semibold">
              {target === "narration" && nav.preview
                ? "Back to narration"
                : "Return"}
            </Text>
            {pill.place && (
              <Text
                numberOfLines={1}
                className="text-foreground flex-shrink text-xs"
              >
                · {pill.place}
              </Text>
            )}
            {target === "narration" && (
              <Icon
                as={ahead ? ArrowDown : ArrowUp}
                size={12}
                className="text-foreground"
              />
            )}
          </Button>
          {!failed && (nav.preview || canPlayHere) && (
            <Button
              variant="secondary"
              className="bg-background h-auto min-h-12 rounded-full px-4"
              disabled={narrationHeld}
              onPress={() => {
                if (canPlayHere) onPlayFromHere?.()
                else dispatch(passageSlice.actions.command(context, "continue"))
              }}
            >
              <Text className="font-semibold">
                {canPlayHere ? "Play from here" : "Continue here"}
              </Text>
            </Button>
          )}
        </View>
      )}
      {nav.preview && surface === "audio" && !failed && (
        <Text className="text-muted-foreground bg-background rounded-full px-3 py-1 text-xs">
          Playback paused for preview
        </Text>
      )}
    </View>
  )
}
