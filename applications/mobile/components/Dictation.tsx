import { Mic, Square } from "lucide-react-native"

import { RequestError } from "@/components/RequestPage"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { type HelperDictation } from "@/hooks/useHelperDictation"

/** The draft with what was said added to the end, within the field's limit. */
export function withDictation(draft: string, said: string, maxLength: number) {
  return [draft.trim(), said.trim()]
    .filter(Boolean)
    .join(" ")
    .slice(0, maxLength)
}

/** Errors and the recording clock, shown with the box being dictated into. */
export function DictationStatus({ dictation }: { dictation: HelperDictation }) {
  return (
    <>
      {dictation.error && <RequestError>{dictation.error}</RequestError>}
      {dictation.phase === "recording" ? (
        <Text
          className="text-destructive text-sm"
          accessibilityLabel={`Recording, ${dictation.elapsed} seconds elapsed`}
        >
          Recording · 0:{String(dictation.elapsed).padStart(2, "0")}
        </Text>
      ) : dictation.phase === "transcribing" ? (
        <Text
          className="text-muted-foreground text-sm"
          accessibilityLiveRegion="polite"
        >
          Transcribing…
        </Text>
      ) : null}
    </>
  )
}

/** Starts a recording, or stops the one running even when the box is busy. */
export function DictationButton({
  dictation,
  disabled,
}: {
  dictation: HelperDictation
  disabled: boolean
}) {
  const recording = dictation.phase === "recording"
  return (
    <Button
      variant={recording ? "destructive" : "outline"}
      size="icon"
      className="h-11 w-11"
      accessibilityLabel={recording ? "Stop recording" : "Record a message"}
      disabled={!recording && (disabled || dictation.phase !== "idle")}
      onPress={() => void dictation.toggle()}
    >
      <Icon
        as={recording ? Square : Mic}
        className={recording ? "text-white" : ""}
        size={18}
      />
    </Button>
  )
}
