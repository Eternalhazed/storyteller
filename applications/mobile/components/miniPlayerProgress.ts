import { positionToPageCount } from "@/links"

const pages = [
  { mode: "text", scope: "chapter", title: "Chapter pages" },
  { mode: "text", scope: "book", title: "Book pages" },
  { mode: "pages-left", scope: "chapter", title: "Chapter pages left" },
  { mode: "pages-left", scope: "book", title: "Book pages left" },
] as const
const narrated = [
  ...pages,
  { mode: "audio", scope: "chapter", title: "Chapter time left" },
  { mode: "audio", scope: "book", title: "Book time left" },
] as const

export type ProgressChoice = (typeof narrated)[number]

export function progressChoices(format: "ebook" | "readaloud") {
  return format === "ebook" ? pages : narrated
}

export function nextProgressChoice(
  choices: readonly ProgressChoice[],
  mode: ProgressChoice["mode"],
  scope: ProgressChoice["scope"],
) {
  const index = choices.findIndex(
    (choice) => choice.scope === scope && choice.mode === mode,
  )
  return choices[index + 1] ?? pages[0]
}

export function formatPages(
  position: number,
  count: number,
  remaining: boolean,
) {
  if (!count) return null
  const total = positionToPageCount(count)
  const current = positionToPageCount(Math.min(count, Math.max(1, position)))
  if (!remaining) return `p. ${current}/${total}`
  const left = total - current
  return `${left} ${left === 1 ? "page" : "pages"} left`
}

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
