import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { type UUID } from "@/uuid"

import {
  type BookDownloadActivity,
  type DownloadTarget,
} from "./downloadLifecycle"
import { isStandaloneAudiobookLocator } from "./locatorFormat"

export type ReadingSession = { bookUuid: UUID } & (
  | { mode: "reading"; format: "ebook" | "readaloud" }
  | { mode: "listening"; format: "audiobook" | "readaloud" }
)

type Download = { downloadStatus: string | null } | null

/** Only this exact format's observed transfer may satisfy the opening intent. */
export function continueDownloadOutcome({
  target,
  activity,
  status,
  observed,
}: {
  target: DownloadTarget
  activity: BookDownloadActivity | null
  status: string | undefined
  observed: boolean
}): "waiting" | "pending" | "open" | "clear" {
  const exact =
    activity?.bookUuid === target.bookUuid && activity.format === target.format
      ? activity
      : null
  if (exact?.phase === "cancelling") return "clear"
  if (status === "DOWNLOADED") return observed ? "open" : "clear"
  if (status === "ERROR" && observed) return "clear"
  if (exact || status === "QUEUED" || status === "DOWNLOADING") return "pending"
  return observed ? "clear" : "waiting"
}

type ContinueBook = {
  uuid: UUID
  status: { name: string } | null
  position: { timestamp: number; locator: ReadiumLocator } | null
  ebook: Download
  readaloud: (Download & { status?: string | null }) | null
  audiobook: Download
}

export type ContinueCandidate<Book> = {
  book: Book
  session: ReadingSession
  /** The format to continue in isn't on this device yet. */
  needsDownload: boolean
}

function isDownloaded(download: Download) {
  return download?.downloadStatus === "DOWNLOADED"
}

/** A read-along can only be downloaded once it has finished syncing. */
function canDownloadReadaloud(book: ContinueBook) {
  return book.readaloud?.status === "ALIGNED"
}

/**
 * The session that continues `wanted` on this device. A downloaded read-along
 * holds both the text and the audio, so it stands in for a missing ebook or
 * audiobook (which can't be downloaded alongside it). Null when nothing usable
 * is on the device or downloadable.
 */
function resolve(
  book: ContinueBook,
  wanted: ReadingSession,
): Omit<ContinueCandidate<ContinueBook>, "book"> | null {
  if (isDownloaded(book[wanted.format])) {
    return { session: wanted, needsDownload: false }
  }
  if (wanted.format !== "readaloud" && isDownloaded(book.readaloud)) {
    return {
      session: { ...wanted, format: "readaloud" } as ReadingSession,
      needsDownload: false,
    }
  }
  if (!book[wanted.format]) return null
  if (wanted.format === "readaloud" && !canDownloadReadaloud(book)) return null
  return { session: wanted, needsDownload: true }
}

/**
 * Prefer the last surface actually opened here; otherwise use saved progress,
 * which may come from another device. A book whose format isn't on this device
 * is still offered, flagged `needsDownload`, so it can be downloaded in place.
 */
export function getContinueReading<Book extends ContinueBook>(
  books: readonly Book[],
  remembered: ReadingSession | null,
  getSession?: (
    uuid: UUID,
  ) => { session?: ReadingSession; openedAt?: number } | undefined,
): ContinueCandidate<Book> | null {
  let recentSession: ContinueCandidate<Book> | null = null
  let recentProgress: ContinueCandidate<Book> | null = null
  let lastSessionAt = -Infinity
  let lastProgressAt = -Infinity

  for (const book of books) {
    if (book.status?.name === "Read") continue
    if (book.uuid === remembered?.bookUuid) {
      const resolved = resolve(book, remembered)
      if (resolved) return { book, ...resolved }
      // Do not silently replace a known reading or listening format.
      continue
    }
    const record = getSession?.(book.uuid)
    if (record?.session) {
      const openedAt = record.openedAt ?? 0
      if (openedAt > lastSessionAt) {
        const resolved = resolve(book, record.session)
        if (resolved) {
          recentSession = { book, ...resolved }
          lastSessionAt = openedAt
        }
      }
      continue
    }

    const position = book.position
    if (!position || position.timestamp <= lastProgressAt || recentSession)
      continue

    const resolved = resolveBookProgress(book)
    if (!resolved) continue

    recentProgress = { book, ...resolved }
    lastProgressAt = position.timestamp
  }

  return recentSession ?? recentProgress
}

export function getBookResume<Book extends ContinueBook>(
  book: Book,
  remembered?: ReadingSession,
): ContinueCandidate<Book> | null {
  const resolved = remembered
    ? resolve(book, remembered)
    : resolveBookProgress(book)
  return resolved ? { book, ...resolved } : null
}

function resolveBookProgress(book: ContinueBook) {
  const locator = book.position?.locator
  if (!locator) return null
  const progress = locator.locations?.totalProgression ?? 0
  if (
    book.status?.name !== "Reading" &&
    !(Number.isFinite(progress) && progress > 0)
  )
    return null

  return isStandaloneAudiobookLocator(locator)
    ? resolve(book, {
        bookUuid: book.uuid,
        mode: "listening",
        format: "audiobook",
      })
    : isDownloaded(book.readaloud) || isDownloaded(book.ebook)
      ? resolve(book, {
          bookUuid: book.uuid,
          mode: "reading",
          format: isDownloaded(book.readaloud) ? "readaloud" : "ebook",
        })
      : canDownloadReadaloud(book)
        ? resolve(book, {
            bookUuid: book.uuid,
            mode: "reading",
            format: "readaloud",
          })
        : resolve(book, {
            bookUuid: book.uuid,
            mode: "reading",
            format: "ebook",
          })
}
