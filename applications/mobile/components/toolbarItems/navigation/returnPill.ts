export type ReturnPillTarget = "narration" | "place"

export const PLAY_FROM_HERE_ACTION = "playFromHere"

type ReturnPillInput = {
  /** Narration, after the reader left it; or the place a jump came from. */
  target: ReturnPillTarget
  page: number | undefined
  /** Shown when the page number is unknown, e.g. the chapter title. */
  fallback?: string | undefined
  direction?: "ahead" | "behind" | undefined
  canPlayHere: boolean
  narrationHeld: boolean
}

export function describeReturnPill({
  target,
  page,
  fallback,
  direction,
  canPlayHere,
  narrationHeld,
}: ReturnPillInput) {
  const place = page === undefined ? fallback : `p. ${page}`
  const spokenPlace = page === undefined ? fallback : `page ${page}`
  return {
    place,
    accessibilityLabel: [
      target === "narration" ? "Return to narration" : "Return to where I was",
      spokenPlace,
      target === "narration" ? direction : undefined,
    ]
      .filter(Boolean)
      .join(", "),
    // Narration held by a selection or lookup must not be moved, by the pill
    // or by the screen-reader action standing in for "Play from here".
    disabled: narrationHeld,
    accessibilityActions:
      canPlayHere && !narrationHeld
        ? [{ name: PLAY_FROM_HERE_ACTION, label: "Play from here" }]
        : [],
  }
}
