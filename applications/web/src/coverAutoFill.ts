import { readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import {
  type CoverCandidate,
  type CoverProvider,
} from "@storyteller-platform/nodekit"
import { sql } from "kysely"

import { type BookWithRelations, getBook, touchBook } from "@/database/books"
import { db } from "@/database/connection"
import {
  type CoverFormat,
  type CoverOrigin,
  setFormatCover,
} from "@/database/images"
import { readHardcoverToken } from "@/database/providerTokens"
import { DATA_DIR } from "@/directories"
import { ingestImage } from "@/images/ingest"
import { logger } from "@/logging"
import { COVER_SIDES, type CoverSide } from "@/metadataImportTypes"
import { getNodeKit } from "@/services/nodekitService"
import { type UUID } from "@/uuid"

const SIDE_FORMATS: Record<CoverSide, CoverFormat[]> = {
  text: ["ebook", "readaloud"],
  audio: ["audiobook"],
}

const SIDE_MEDIA_KIND: Record<CoverSide, CoverCandidate["mediaKind"]> = {
  text: "ebook",
  audio: "audiobook",
}

type CoverRow = {
  format: CoverFormat
  coverImageUuid: UUID | null
  coverOrigin: CoverOrigin
  fingerprint: string | null
}

/** Read at the moment of writing, so a cover set meanwhile is never replaced. */
async function readCoverRows(bookUuid: UUID): Promise<CoverRow[]> {
  return db
    .selectFrom("ebook")
    .select([
      sql<CoverFormat>`'ebook'`.as("format"),
      "coverImageUuid",
      "coverOrigin",
      "fingerprint",
    ])
    .where("bookUuid", "=", bookUuid)
    .unionAll(
      db
        .selectFrom("audiobook")
        .select([
          sql<CoverFormat>`'audiobook'`.as("format"),
          "coverImageUuid",
          "coverOrigin",
          "fingerprint",
        ])
        .where("bookUuid", "=", bookUuid),
    )
    .unionAll(
      db
        .selectFrom("readaloud")
        .select([
          sql<CoverFormat>`'readaloud'`.as("format"),
          "coverImageUuid",
          "coverOrigin",
          "fingerprint",
        ])
        .where("bookUuid", "=", bookUuid),
    )
    .execute()
}

/** No cover, and not one someone removed on purpose. */
function isBlank(row: CoverRow): boolean {
  return row.coverImageUuid === null && row.coverOrigin !== "cleared"
}

type TitleKey = { main: string; subtitle: string; volume: string }

/**
 * The parts of a title that identify the book. The main title and subtitle
 * are compared separately ("Halo: First Strike" is not "Halo: The Fall of
 * Reach"), bracketed notes like "(Unabridged)" are dropped but a number in
 * them is kept as the volume ("(Book 3)", "(#8)").
 */
export function titleKey(title: string): TitleKey {
  const plain = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
  const volume = [...plain.matchAll(/[([][^)\]]*?(\d+)[^)\]]*[)\]]/g)]
    .map((match) => String(Number(match[1])))
    .join(",")
  const words = (text: string) =>
    text
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
  const [main = "", ...rest] = plain
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .split(/:|\s[-\u2013\u2014]\s/)
  return {
    main: words(main).replace(/^(the|a|an) /, ""),
    subtitle: words(rest.join(" ")),
    volume,
  }
}

/**
 * How well a candidate's title names the book: 0 exactly, 1 with a subtitle
 * the book's title leaves out, null not the same book. A book with a
 * subtitle only takes the same subtitle, so a series name never matches one
 * of its volumes, and differing volume numbers never match.
 */
export function titleMatch(bookTitle: string, candidateTitle: string) {
  const book = titleKey(bookTitle)
  const candidate = titleKey(candidateTitle)
  if (!book.main || book.main !== candidate.main) return null
  if (book.volume && candidate.volume && book.volume !== candidate.volume) {
    return null
  }
  if (book.subtitle === candidate.subtitle) return 0
  return book.subtitle ? null : 1
}

/**
 * Only an exact title match is used: a cover nobody chose has to be the right
 * book, and a blank cover is better than another book's. A closer title wins,
 * then a cover of the same kind (the square audiobook art for an audiobook);
 * the same book's other cover is still better than none.
 */
export function pickCover(
  candidates: CoverCandidate[],
  side: CoverSide,
  title: string,
): CoverCandidate | undefined {
  return candidates
    .filter((candidate) => candidate.url.startsWith("https://"))
    .flatMap((candidate) => {
      const rank =
        candidate.title === undefined
          ? null
          : titleMatch(title, candidate.title)
      if (rank === null) return []
      const kind = candidate.mediaKind === SIDE_MEDIA_KIND[side] ? 0 : 1
      return [{ candidate, rank: rank * 2 + kind }]
    })
    .sort((a, b) => a.rank - b.rank)[0]?.candidate
}

function isRateLimited(error: unknown): boolean {
  return error instanceof Error && error.message === "rateLimited"
}

export type CoverFillResult = {
  /** Sides that got a cover from a provider */
  filled: CoverSide[]
  /** Sides whose blank formats took the cover another format already had */
  copied: CoverSide[]
  /** Sides searched without an exact match */
  unmatched: CoverSide[]
  /** A provider could not be searched; worth trying again later */
  incomplete: boolean
}

/**
 * Gives every format that shows no cover one: the cover its sibling format
 * already shows (an ebook's cover for its read-along), otherwise the first
 * exact title match from the cover providers. Covers already on the book are
 * never replaced, and a removed cover stays removed. Throws when a provider
 * is rate limiting, so a library-wide pass can stop.
 */
export async function fillMissingCovers(
  book: BookWithRelations,
): Promise<CoverFillResult> {
  const result: CoverFillResult = {
    filled: [],
    copied: [],
    unmatched: [],
    incomplete: false,
  }
  const rows = await readCoverRows(book.uuid)
  const sideRows = (side: CoverSide) =>
    rows.filter((row) => SIDE_FORMATS[side].includes(row.format))

  const searchSides: CoverSide[] = []
  for (const side of COVER_SIDES) {
    const blank = sideRows(side).filter(isBlank)
    if (!blank.length) continue
    const shown = sideRows(side).find((row) => row.coverImageUuid !== null)
    if (!shown?.coverImageUuid) {
      searchSides.push(side)
      continue
    }
    for (const row of blank) {
      await setFormatCover(row.format, book.uuid, {
        imageUuid: shown.coverImageUuid,
        origin: "extracted",
        extractedFrom: row.fingerprint,
      })
    }
    result.copied.push(side)
  }
  if (result.copied.length) await touchBook(book.uuid)
  if (!searchSides.length) return result

  const { token } = await readHardcoverToken()
  const providers: CoverProvider[] = token ? ["apple", "hardcover"] : ["apple"]
  const picks = new Map<CoverSide, CoverCandidate>()
  for (const provider of providers) {
    let candidates: CoverCandidate[]
    try {
      candidates = await getNodeKit().coverSearch({
        title: book.title,
        ...(book.authors[0] && { author: book.authors[0].name }),
        provider,
      })
    } catch (error) {
      if (isRateLimited(error)) throw error
      logger.warn({
        msg: "Could not search a cover provider",
        provider,
        bookUuid: book.uuid,
        error: error instanceof Error ? error.message : String(error),
      })
      result.incomplete = true
      continue
    }
    for (const side of searchSides) {
      if (picks.has(side)) continue
      const pick = pickCover(candidates, side, book.title)
      if (pick) picks.set(side, pick)
    }
    if (picks.size === searchSides.length) break
  }

  for (const side of searchSides) {
    const pick = picks.get(side)
    if (!pick) {
      result.unmatched.push(side)
      continue
    }
    const downloaded = await getNodeKit().download({
      url: pick.url,
      provider: pick.provider,
    })
    const image = await ingestImage(downloaded.bytes, {
      sourceName: downloaded.filename,
    })
    if (!image) {
      result.unmatched.push(side)
      continue
    }
    const stillBlank = (await readCoverRows(book.uuid)).filter(
      (row) => SIDE_FORMATS[side].includes(row.format) && isBlank(row),
    )
    for (const row of stillBlank) {
      await setFormatCover(row.format, book.uuid, {
        imageUuid: image.uuid,
        origin: "user",
      })
    }
    if (stillBlank.length) result.filled.push(side)
  }
  if (result.filled.length) await touchBook(book.uuid)

  return result
}

/** Never throws: a cover lookup must not fail the import that triggered it. */
export async function fillCoversForNewBook(bookUuid: UUID): Promise<void> {
  try {
    const book = await getBook(bookUuid)
    if (!book) return
    const result = await fillMissingCovers(book)
    if (
      result.filled.length ||
      result.copied.length ||
      result.unmatched.length
    ) {
      logger.info({
        msg: "Looked up covers for a new book",
        bookUuid,
        ...result,
      })
    }
  } catch (error) {
    logger.warn({
      msg: "Cover lookup for a new book failed",
      bookUuid,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** Format files already looked up, so a restart does not search them again. */
const ATTEMPTS_FILE = join(DATA_DIR, "cover-autofill-attempts.json")

/** Apple allows about 20 searches a minute; leave room for people searching. */
const BACKFILL_PAUSE_MS = 4000

async function readAttempts(): Promise<Set<string>> {
  let text: string
  try {
    text = await readFile(ATTEMPTS_FILE, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set()
    throw error
  }
  try {
    return new Set(JSON.parse(text) as string[])
  } catch {
    logger.warn({
      msg: "Starting over: the cover lookup record was unreadable",
    })
    return new Set()
  }
}

async function getBookUuidsMissingCovers(): Promise<UUID[]> {
  const rows = await db
    .selectFrom("ebook")
    .select("ebook.bookUuid")
    .where("ebook.coverImageUuid", "is", null)
    .where("ebook.coverOrigin", "!=", "cleared")
    .union(
      db
        .selectFrom("audiobook")
        .select("audiobook.bookUuid")
        .where("audiobook.coverImageUuid", "is", null)
        .where("audiobook.coverOrigin", "!=", "cleared"),
    )
    .union(
      db
        .selectFrom("readaloud")
        .select("readaloud.bookUuid")
        .where("readaloud.coverImageUuid", "is", null)
        .where("readaloud.coverOrigin", "!=", "cleared"),
    )
    .execute()
  return rows.map((row) => row.bookUuid)
}

/**
 * Looks up covers for every book that shows a blank one, at server start, in
 * the background and at a pace the providers allow. Each format file is
 * searched once; a replaced file (new fingerprint) is searched again, as is
 * one a provider could not be asked about. A provider rate limiting ends the
 * pass until the next start.
 */
export async function backfillCovers(): Promise<void> {
  try {
    const attempted = await readAttempts()
    let filled = 0
    let searched = 0
    // Only a provider search counts against the rate limit; a copy from a
    // sibling format needs no pause after it
    let pause = false
    for (const bookUuid of await getBookUuidsMissingCovers()) {
      const blank = (await readCoverRows(bookUuid)).filter(isBlank)
      const keys = blank.map(
        (row) => `${row.format}:${bookUuid}:${row.fingerprint ?? ""}`,
      )
      if (!keys.length || keys.every((key) => attempted.has(key))) continue
      const book = await getBook(bookUuid)
      if (!book) continue

      if (pause) await sleep(BACKFILL_PAUSE_MS)
      searched++
      pause = true
      let result: CoverFillResult
      try {
        result = await fillMissingCovers(book)
      } catch (error) {
        if (isRateLimited(error)) {
          logger.warn({ msg: "Cover providers are rate limiting; stopping" })
          break
        }
        logger.warn({
          msg: "Cover lookup failed",
          bookUuid,
          error: error instanceof Error ? error.message : String(error),
        })
        continue
      }
      filled += result.filled.length + result.copied.length
      pause =
        result.incomplete ||
        result.unmatched.length > 0 ||
        result.filled.length > 0
      if (result.incomplete) continue
      for (const key of keys) attempted.add(key)
      await writeFile(`${ATTEMPTS_FILE}.tmp`, JSON.stringify([...attempted]))
      await rename(`${ATTEMPTS_FILE}.tmp`, ATTEMPTS_FILE)
    }
    if (searched) {
      logger.info({
        msg: "Looked up covers for books without one",
        searched,
        filled,
      })
    }
  } catch (error) {
    logger.warn({
      msg: "Failed to look up missing covers",
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
