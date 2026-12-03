import { Pause, Play } from "lucide-react-native"
import { ActivityIndicator } from "react-native"
import { useCSSVariable } from "uniwind"

import { useColorTheme } from "@/hooks/useColorTheme"
import { cn } from "@/lib/utils"
import { Storyteller } from "@/modules/readium"
import { useAppSelector } from "@/store/appState"
import {
  getIsAudioLoading,
  getIsPlaying,
} from "@/store/selectors/bookshelfSelectors"

import { Button, type ButtonProps } from "./ui/button"
import { Icon } from "./ui/icon"

type Props = {
  size?: number | undefined
  automaticRewind?: boolean
  buttonSize?: ButtonProps["size"]
  /**
   * A soft circle of the accent colour behind an accent icon, so play stands
   * out from the controls around it without a solid fill.
   */
  tonal?: boolean
}

export function PlayPause({
  size = 24,
  automaticRewind = true,
  buttonSize = "icon",
  tonal = false,
}: Props) {
  const isPlaying = useAppSelector(getIsPlaying)
  const isLoading = useAppSelector(getIsAudioLoading)
  const preview = useAppSelector(
    ({ bookshelf, passage }) =>
      passage.navigation?.context.bookUuid ===
        bookshelf.currentlyPlayingBookUuid && passage.navigation.preview,
  )
  const { foreground } = useColorTheme()
  const primary = useCSSVariable("--color-primary") as string
  const iconColor = tonal ? primary : foreground
  const buttonClassName = cn(tonal && "bg-primary/15 rounded-full")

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
      <Icon
        as={Pause}
        fill={iconColor}
        className={cn(tonal && "text-primary")}
        size={size}
      />
    </Button>
  ) : (
    <Button
      accessibilityLabel="Play"
      accessibilityHint={
        preview
          ? "Return to your saved place or choose Continue here before playing."
          : undefined
      }
      disabled={preview}
      variant="ghost"
      size={buttonSize}
      className={buttonClassName}
      onPress={() => {
        Storyteller.play(automaticRewind)
      }}
    >
      <Icon
        as={Play}
        fill={iconColor}
        className={cn("bg-transparent", tonal && "text-primary")}
        size={size}
      />
    </Button>
  )
}
