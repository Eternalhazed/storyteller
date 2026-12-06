import { z } from "zod"

import { type CatalogWork } from "@/catalog/types"

/**
 * Limits the reader set in the conversation. Unlike profile preferences
 * they are hard: they hold for every later turn until the reader changes
 * them, and picks that break one the catalog can check are dropped.
 */
export const conversationLimitsSchema = z.object({
  /** Fewest books a series must have. */
  minSeriesBooks: z.number().int().min(1).max(100).nullable(),
  /** Most books a series may have. */
  maxSeriesBooks: z.number().int().min(1).max(100).nullable(),
  shape: z.enum(["series", "standalone"]).nullable(),
  /** Genres or subjects the reader ruled out ("mysteries"). */
  excludeSubjects: z.array(z.string().trim().min(1).max(60)).max(8),
  /** When or where the books are set ("1800s to before WWII, not the US"). */
  era: z.string().trim().min(1).max(120).nullable(),
  format: z.enum(["audiobook", "ebook"]).nullable(),
  /** How many books the reader wants shown. */
  count: z.number().int().min(1).max(50).nullable(),
})

export type ConversationLimits = z.infer<typeof conversationLimitsSchema>

export const NO_LIMITS: ConversationLimits = {
  minSeriesBooks: null,
  maxSeriesBooks: null,
  shape: null,
  excludeSubjects: [],
  era: null,
  format: null,
  count: null,
}

/** One removable limit as the reader sees it. */
export type LimitLabel = {
  label: string
  /** The follow-up message that lifts it. */
  remove: string
}

export function limitLabels(limits: ConversationLimits): LimitLabel[] {
  const { minSeriesBooks: min, maxSeriesBooks: max } = limits
  const labels: LimitLabel[] = []
  if (limits.shape === "standalone") {
    labels.push({ label: "Standalones", remove: "Series are fine too." })
  } else if (min !== null || max !== null) {
    const length =
      min !== null && max !== null
        ? min === max
          ? `${String(min)} books`
          : `${String(min)}–${String(max)} books`
        : min !== null
          ? `${String(min)}+ books`
          : `up to ${String(max)} books`
    labels.push({
      label: `Series of ${length}`,
      remove: "Any series length is fine.",
    })
  } else if (limits.shape === "series") {
    labels.push({ label: "Series only", remove: "Standalones are fine too." })
  }
  for (const subject of limits.excludeSubjects) {
    labels.push({
      label: `No ${subject}`,
      remove: `${subject[0]?.toUpperCase() ?? ""}${subject.slice(1)} are fine again.`,
    })
  }
  if (limits.era) {
    labels.push({ label: limits.era, remove: "Any time or setting is fine." })
  }
  if (limits.format) {
    labels.push({
      label: limits.format === "audiobook" ? "Audiobooks" : "Ebooks",
      remove: "Any format is fine.",
    })
  }
  if (limits.count !== null) {
    labels.push({
      label: `${String(limits.count)} ${limits.count === 1 ? "book" : "books"}`,
      remove: "Show however many fit.",
    })
  }
  return labels
}

/** "Mysteries" and "Mystery, Thriller & Suspense" share a stem. */
function stems(text: string): string[] {
  return (
    text
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((word) => word.length > 2)
      // "mysteries" and "mystery" share "myster".
      .map((word) => word.replace(/(?:ies|y|es|s)$/, ""))
  )
}

/**
 * Why a pick breaks a limit the catalog can check, or null. Era stays a
 * rule for the model: catalog data cannot tell when a book is set.
 */
export function limitBreach(
  work: CatalogWork,
  /**
   * Books in the pick's series: null when it stands alone, undefined when
   * it belongs to a series the catalog could not list.
   */
  seriesBooks: number | null | undefined,
  limits: ConversationLimits,
): string | null {
  if (limits.shape === "standalone") {
    if (seriesBooks !== null) return "part of a series"
  } else if (
    (limits.shape === "series" ||
      limits.minSeriesBooks !== null ||
      limits.maxSeriesBooks !== null) &&
    seriesBooks === null
  ) {
    return "not part of a series"
  }
  if (typeof seriesBooks === "number") {
    if (
      (limits.minSeriesBooks !== null && seriesBooks < limits.minSeriesBooks) ||
      (limits.maxSeriesBooks !== null && seriesBooks > limits.maxSeriesBooks)
    )
      return `series has ${String(seriesBooks)} books`
  }
  if (limits.format === "audiobook" && !work.key.startsWith("audible:"))
    return "no audiobook"
  const subjects = new Set(work.subjects.flatMap(stems))
  const excluded = limits.excludeSubjects.find((subject) => {
    const words = stems(subject)
    return words.length > 0 && words.every((word) => subjects.has(word))
  })
  return excluded ? `about ${excluded}` : null
}

/** A plain sentence when fewer picks survive than the reader asked for. */
export function shortfallText(
  shown: number,
  limits: ConversationLimits,
  dropped: number,
  maxPicks: number,
): string | null {
  const wanted = limits.count
  const parts: string[] = []
  if (wanted !== null && wanted > maxPicks) {
    parts.push(`I can show at most ${String(maxPicks)} at a time.`)
  }
  const target = wanted === null ? null : Math.min(wanted, maxPicks)
  if (target !== null && shown < target) {
    parts.push(
      shown
        ? `Only ${String(shown)} of the ${String(target)} you asked for fit your limits.`
        : "Nothing I found fits all your limits.",
    )
  } else if (dropped > 0) {
    parts.push(`I left out ${String(dropped)} that didn’t fit your limits.`)
  }
  return parts.length ? parts.join(" ") : null
}
