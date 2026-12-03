/**
 * The share of the book read, from the locator's total progression. Home and
 * the mini player both report this one number, so they never disagree.
 */
export function bookProgressFraction(
  totalProgression: number | undefined,
): number {
  if (totalProgression === undefined || !Number.isFinite(totalProgression)) {
    return 0
  }
  return Math.min(1, Math.max(0, totalProgression))
}

/**
 * The percentage beside the time or pages left. In book scope the bar shows
 * the same fraction; in chapter scope the bar covers the chapter or track, so
 * the label says the percentage belongs to the book.
 */
export function formatBookPercent(
  fraction: number,
  scope: "book" | "chapter",
): string {
  const percent = `${Math.round(fraction * 100)}%`
  return scope === "book" ? percent : `${percent} of book`
}
