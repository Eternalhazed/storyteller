import { Pause, Play } from "lucide-react-native"
import { useId } from "react"
import { ActivityIndicator, Platform, StyleSheet } from "react-native"
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg"
import { useCSSVariable } from "uniwind"

import { useColorTheme } from "@/hooks/useColorTheme"
import { cn } from "@/lib/utils"
import { Storyteller } from "@/modules/readium"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import {
  getIsAudioLoading,
  getIsPlaying,
} from "@/store/selectors/bookshelfSelectors"
import {
  isMoving,
  passageSlice,
  samePassageContext,
} from "@/store/slices/passageSlice"

import { Button, type ButtonProps } from "./ui/button"
import { Icon } from "./ui/icon"

type Props = {
  size?: number | undefined
  automaticRewind?: boolean
  buttonSize?: ButtonProps["size"]
  /**
   * A faint wash of the accent colour behind the icon, just enough to set
   * play apart from the skip controls beside it.
   */
  tonal?: boolean
}

/** The accent colour fading from the centre to almost nothing at the edge. */
function TonalBackdrop({ color }: { color: string }) {
  const id = `play-tonal-${useId().replace(/[^a-zA-Z0-9]/g, "")}`
  return (
    <Svg
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      viewBox="0 0 100 100"
    >
      <Defs>
        <RadialGradient id={id} cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor={color} stopOpacity={0.16} />
          <Stop offset="1" stopColor={color} stopOpacity={0.03} />
        </RadialGradient>
      </Defs>
      <Circle cx="50" cy="50" r="50" fill={`url(#${id})`} />
    </Svg>
  )
}

export function PlayPause({
  size = 24,
  automaticRewind = true,
  buttonSize = "icon",
  tonal = false,
}: Props) {
  const isPlaying = useAppSelector(getIsPlaying)
  const isLoading = useAppSelector(getIsAudioLoading)
  const dispatch = useAppDispatch()
  const navigation = useAppSelector(({ bookshelf, passage }) => {
    const nav = passage.navigation
    return nav &&
      nav.context.bookUuid === bookshelf.currentlyPlayingBookUuid &&
      nav.context.format === bookshelf.currentlyPlayingFormat
      ? nav
      : null
  })
  const narrationHeld = useAppSelector(
    ({ passage }) =>
      !!navigation &&
      !!passage.narrationHold &&
      samePassageContext(passage.narrationHold, navigation.context),
  )
  const preview = navigation?.preview ?? false
  const resumeNarration =
    Platform.OS === "android" &&
    navigation?.context.surface === "text" &&
    navigation.context.format === "readaloud" &&
    (preview || navigation.detached)
  const { foreground } = useColorTheme()
  const primary = useCSSVariable("--color-primary") as string
  const buttonClassName = cn(
    "min-h-12 min-w-12",
    size > 40 && "h-auto w-auto sm:h-auto sm:w-auto",
    tonal && "overflow-hidden rounded-full",
  )
  const backdrop = tonal ? <TonalBackdrop color={primary} /> : null

  if (isLoading) {
    return (
      <ActivityIndicator
        accessibilityLabel="Loading audio"
        accessibilityRole="progressbar"
        size={size}
      />
    )
  }

  return isPlaying ? (
    <Button
      accessibilityLabel="Pause"
      variant="ghost"
      size={buttonSize}
      className={buttonClassName}
      onPress={() => {
        Storyteller.pause()
      }}
    >
      {backdrop}
      <Icon as={Pause} fill={foreground} size={size} />
    </Button>
  ) : (
    <Button
      accessibilityLabel="Play"
      accessibilityHint={
        resumeNarration
          ? "Returns to the current narration sentence."
          : preview
            ? "Return to your saved place or choose Continue here before playing."
            : undefined
      }
      disabled={
        resumeNarration ? narrationHeld || isMoving(navigation.move) : preview
      }
      variant="ghost"
      size={buttonSize}
      className={buttonClassName}
      onPress={() => {
        if (resumeNarration) {
          dispatch(
            passageSlice.actions.command(
              navigation.context,
              "resume-narration",
            ),
          )
          return
        }
        Storyteller.play(automaticRewind)
      }}
    >
      {backdrop}
      <Icon
        as={Play}
        fill={foreground}
        className="bg-transparent"
        size={size}
      />
    </Button>
  )
}
