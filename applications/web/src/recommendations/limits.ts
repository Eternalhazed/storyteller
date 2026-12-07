import { z } from "zod"

import { type CatalogWork } from "@/catalog/types"

/**
 * Limits the reader set in the conversation. They hold for every later turn
 * until the reader changes them. A ruled-out subject is hard: picks about it
 * are dropped. Series shape and length and format are kept as near misses:
 * shown after the picks that fit everything, labelled with what they miss.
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
    // The model names a subject in the singular or plural ("mystery",
    // "mysteries"); this wording reads right for both.
    labels.push({
      label: `No ${subject}`,
      remove: `You can include ${subject} again.`,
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
 * Why a pick is ruled out by a limit, or null: a subject the reader excluded.
 * Era stays a rule for the model: catalog data cannot tell when a book is
 * set. Fiction is enforced for every pick, and books the reader has are
 * never picks, so neither is a limit here.
 */
export function limitBreach(
  work: CatalogWork,
  limits: ConversationLimits,
): string | null {
  const subjects = new Set(work.subjects.flatMap(stems))
  const excluded = limits.excludeSubjects.find((subject) => {
    const words = stems(subject)
    return words.length > 0 && words.every((word) => subjects.has(word))
  })
  return excluded ? `about ${excluded}` : null
}

/** A limit a pick misses that the reader may live with, and how to say so. */
export type NearMiss = {
  /** For the card: "3-book series, short of the 5 you asked for". */
  label: string
  /** For the reply: "a trilogy". */
  noun: string
}

function seriesNoun(books: number): string {
  return books === 2
    ? "a duology"
    : books === 3
      ? "a trilogy"
      : `a ${String(books)}-book series`
}

/**
 * The limits a pick misses but is still worth showing for: series or
 * standalone, series length and audiobook.
 */
export function nearMisses(
  work: CatalogWork,
  /**
   * Books in the pick's series: null when it stands alone, undefined when
   * it belongs to a series the catalog could not list.
   */
  seriesBooks: number | null | undefined,
  limits: ConversationLimits,
): NearMiss[] {
  const { minSeriesBooks: min, maxSeriesBooks: max } = limits
  const misses: NearMiss[] = []
  if (limits.shape === "standalone") {
    if (seriesBooks !== null) {
      misses.push(
        typeof seriesBooks === "number"
          ? {
              label: `Part of a ${String(seriesBooks)}-book series`,
              noun: seriesNoun(seriesBooks),
            }
          : { label: "Part of a series", noun: "a series book" },
      )
    }
  } else if (
    (limits.shape === "series" || min !== null || max !== null) &&
    seriesBooks === null
  ) {
    misses.push({ label: "Standalone", noun: "a standalone" })
  } else if (typeof seriesBooks === "number") {
    // a series the catalog could not list cannot be measured
    const books = String(seriesBooks)
    if (min !== null && seriesBooks < min) {
      misses.push({
        label: `${books}-book series, short of the ${String(min)} you asked for`,
        noun: seriesNoun(seriesBooks),
      })
    } else if (max !== null && seriesBooks > max) {
      misses.push({
        label: `${books}-book series, more than the ${String(max)} you asked for`,
        noun: seriesNoun(seriesBooks),
      })
    }
  }
  if (limits.format === "audiobook" && !work.key.startsWith("audible:")) {
    misses.push({ label: "Ebook only", noun: "an ebook-only book" })
  }
  return misses
}

function listed(items: string[]): string {
  return items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`
}

/**
 * Plain sentences about how the picks shown fit: how many fit everything
 * and which are close, fewer than asked for, or how many were left out.
 */
export function fitText({
  fits,
  close,
  limits,
  dropped,
  maxPicks,
}: {
  /** Picks shown that fit every limit. */
  fits: number
  /** How each near miss shown falls short ("a trilogy"). */
  close: string[]
  limits: ConversationLimits
  /** Picks left out for a limit that rules them out. */
  dropped: number
  maxPicks: number
}): string | null {
  const wanted = limits.count
  const shown = fits + close.length
  const parts: string[] = []
  if (wanted !== null && wanted > maxPicks) {
    parts.push(`I can show at most ${String(maxPicks)} at a time.`)
  }
  if (close.length) {
    parts.push(
      `${fits ? `${String(fits)} fit everything you asked` : "None fit everything you asked"}; ${String(close.length)} ${close.length === 1 ? "is" : "are"} close: ${listed(close)}.`,
    )
  }
  const target = wanted === null ? null : Math.min(wanted, maxPicks)
  if (target !== null && shown < target) {
    parts.push(
      shown
        ? close.length
          ? `That's ${String(shown)} of the ${String(target)} you asked for.`
          : `Only ${String(shown)} of the ${String(target)} you asked for fit your limits.`
        : "Nothing I found fits all your limits.",
    )
  } else if (dropped > 0) {
    parts.push(`I left out ${String(dropped)} that didn’t fit your limits.`)
  }
  return parts.length ? parts.join(" ") : null
}
