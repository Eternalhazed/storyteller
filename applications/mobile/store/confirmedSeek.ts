import { Storyteller } from "@/modules/readium"
import type { UUID } from "@/uuid"

// seekTo can resolve before Android has changed tracks, or without moving
// when the controller is gone. Only the player's own clock confirms arrival.
export async function seekAndConfirm({
  bookUuid,
  relativeUri,
  seconds,
  current,
  delay,
  skipEmit,
}: {
  bookUuid: UUID
  relativeUri: string
  seconds: number
  current: () => boolean
  delay: (ms: number) => Promise<void>
  skipEmit?: true
}) {
  if (!current()) throw new Error("Player changed")
  if (skipEmit) await Storyteller.seekTo(relativeUri, seconds, true)
  else await Storyteller.seekTo(relativeUri, seconds)
  const sought = Date.now()
  let lastPosition: number | undefined
  for (let attempt = 0; attempt < 12 && current(); attempt++) {
    const track = await Storyteller.getCurrentTrack()
    if (track?.bookUuid === bookUuid && track.relativeUri === relativeUri) {
      const position = await Storyteller.getPosition()
      // The playback event can lag behind the native clock. Allow up to 4x
      // drift only when the clock actually advances, never for a stuck seek.
      const advance =
        lastPosition !== undefined && position > lastPosition
          ? ((Date.now() - sought) / 1000) * 4
          : 0
      lastPosition = position
      if (
        current() &&
        position > seconds - 0.5 &&
        position < seconds + 0.5 + advance
      )
        return
    }
    if (attempt < 11 && current()) await delay(80)
  }
  throw new Error("Player did not reach the selected position")
}
