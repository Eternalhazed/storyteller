import { skipToken } from "@reduxjs/toolkit/query"
import { ArrowDown, ArrowUp, Undo2Icon } from "lucide-react-native"
import { View } from "react-native"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import { useGetBookPositionsQuery } from "@/store/localApi"
import {
  type PassageContext,
  isMoving,
  passageSlice,
  samePassageContext,
} from "@/store/slices/passageSlice"

import { getReaderBookPage } from "./readerPageNumber"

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
  const { data: positions } = useGetBookPositionsQuery(
    nav?.detached ? { bookUuid, format: "readaloud" } : skipToken,
  )

  if (!nav || (placement === "menu" && (!nav.preview || nav.move))) return null
  const busy = isMoving(nav.move)
  const failed = nav.move?.state === "failed"
  const remote = !!nav.remote && !nav.preview && !nav.detached && !busy
  const narrationProgress = narrationLocator?.locations?.totalProgression
  const viewedProgress = nav.viewport.locator.locations?.totalProgression
  const ahead = narrationDirection
    ? narrationDirection === "ahead"
    : narrationProgress !== undefined && viewedProgress !== undefined
      ? narrationProgress >= viewedProgress
      : (narrationLocator?.locations?.progression ?? 0) >=
        (nav.viewport.locator.locations?.progression ?? 0)
  const narrationPage = getReaderBookPage(
    narrationLocator,
    positions?.length ?? 0,
  )
  const pageLabel =
    narrationPage === undefined
      ? narrationLocator?.title
      : `Page ${narrationPage}`

  return (
    <View className="bg-background border-border max-w-full self-end rounded-lg border px-1">
      {placement === "menu" ? (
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
      ) : (
        <>
          {busy ? (
            <Text
              accessibilityLiveRegion="polite"
              className="px-3 py-3 text-sm"
            >
              {nav.move?.purpose === "play-here"
                ? "Starting narration here…"
                : nav.move?.purpose === "continue"
                  ? "Saving your place…"
                  : "Moving to passage…"}
            </Text>
          ) : (
            <>
              {failed && (
                <View className="px-3 pt-2">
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
                <View className="px-2">
                  <Text
                    accessibilityLiveRegion="polite"
                    className="px-1 pt-2 text-sm"
                  >
                    Other device has a newer position.
                  </Text>
                  <View className="flex-row flex-wrap">
                    <Button
                      variant="ghost"
                      className="h-auto min-h-12"
                      onPress={() =>
                        dispatch(
                          passageSlice.actions.command(context, "remote"),
                        )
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
              <View className="flex-row flex-wrap items-center justify-end">
                {nav.detached && (
                  <Button
                    accessibilityLabel={[
                      "Back to narration",
                      pageLabel,
                      ahead ? "ahead" : "behind",
                    ]
                      .filter(Boolean)
                      .join(", ")}
                    className="mx-1 mt-1 h-auto min-h-11 self-end rounded-full px-3"
                    disabled={narrationHeld}
                    onPress={() =>
                      dispatch(
                        passageSlice.actions.command(
                          context,
                          "reveal-narration",
                        ),
                      )
                    }
                  >
                    <Icon as={ahead ? ArrowDown : ArrowUp} size={16} />
                    <Text className="text-primary-foreground text-sm font-semibold">
                      Back to narration{pageLabel ? ` · ${pageLabel}` : ""}
                    </Text>
                  </Button>
                )}
                {!remote && !nav.detached && (
                  <Button
                    accessibilityLabel="Back to where I was"
                    variant="ghost"
                    disabled={narrationHeld}
                    className="h-auto min-h-12 max-w-full px-3"
                    onPress={() =>
                      dispatch(passageSlice.actions.command(context, "return"))
                    }
                  >
                    <Icon as={Undo2Icon} size={18} />
                    <Text className="flex-shrink text-sm font-semibold">
                      Back to where I was
                    </Text>
                  </Button>
                )}
                {(nav.detached || nav.preview) && onPlayFromHere && (
                  <Button
                    variant="ghost"
                    className="h-auto min-h-11 self-end rounded-full px-3"
                    onPress={onPlayFromHere}
                  >
                    <Text className="text-sm font-semibold">
                      Play from here
                    </Text>
                  </Button>
                )}
              </View>
              {nav.preview && surface === "audio" && !failed && (
                <Text className="text-muted-foreground px-3 pb-2 text-xs">
                  Playback paused for preview
                </Text>
              )}
            </>
          )}
        </>
      )}
    </View>
  )
}
