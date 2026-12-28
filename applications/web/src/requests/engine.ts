import { createHash } from "node:crypto"
import { copyFile, mkdir, readdir, rm, rmdir, stat } from "node:fs/promises"
import { dirname, join, relative, resolve, sep } from "node:path"

import {
  DeliveryError,
  deliverFormat,
  isPresent,
} from "@/assets/library/deliver"
import { pathBelongsTo } from "@/assets/library/paths"
import { isAudioFile } from "@/audio"
import {
  type BookRequest,
  type BookRequestUpdate,
  type RequestEventInput,
  getOpenBookRequests,
  getWantedFiles,
  updateBookRequest,
} from "@/database/bookRequests"
import { getBook } from "@/database/books"
import { getJob, getLatestJobForBook } from "@/database/jobs"
import { CACHE_DIR } from "@/directories"
import { type JobStatus } from "@/jobStatuses"
import { logger } from "@/logging"
import { enqueueBookAlign } from "@/work/distributor"

import {
  type AcquisitionAdapter,
  AdapterError,
  type ReleaseRef,
} from "./adapter"
import { replaceStalledRelease } from "./automatic"
import { convertKindleBook, kindleConverter } from "./convert"
import { EPUB_FILE, KINDLE_FILE, KINDLE_TYPES } from "./matching"
import {
  type AlignStatus,
  type ChosenRelease,
  type FormatStatus,
  type Milestone,
  type ReleaseFile,
  type RequestFormat,
  type TorrentStatus,
} from "./types"

/** No new bytes for this long after adding means the download is stalled. */
export const STALL_MS = 30 * 60_000
/**
 * How far behind the stall clock may fall while the client keeps a download
 * waiting in its queue; holding it there costs one write a minute.
 */
const QUEUED_CLOCK_MS = 60_000

export type RequestNotifier = (
  request: BookRequest,
  milestone: Milestone,
) => Promise<void>

export type EngineDeps = {
  adapter: AcquisitionAdapter
  /** Where this server sees the adapter's download folder. */
  seedDir: string
  notify: RequestNotifier
  notifyReplacement?: (
    request: BookRequest,
    format: RequestFormat,
  ) => Promise<void>
  now?: () => number
  /** Where a book's tracks are copied apart from a shared folder. */
  stagingDir?: string
  /** Calibre's `ebook-convert`; by default the configured one. */
  converter?: string | null
}

type FormatFields = {
  status: FormatStatus
  release: ChosenRelease | null
  infohash: string | null
  bytesDone: number
  progressAt: number | null
  addedAt: number | null
  replacementRetryAt: number | null
}

function formatFields(
  request: BookRequest,
  format: RequestFormat,
): FormatFields {
  return format === "ebook"
    ? {
        status: request.ebookStatus,
        release: request.ebookRelease,
        infohash: request.ebookInfohash,
        bytesDone: request.ebookBytesDone,
        progressAt: request.ebookProgressAt,
        addedAt: request.ebookAddedAt,
        replacementRetryAt: request.ebookReplacementRetryAt,
      }
    : {
        status: request.audioStatus,
        release: request.audioRelease,
        infohash: request.audioInfohash,
        bytesDone: request.audioBytesDone,
        progressAt: request.audioProgressAt,
        addedAt: request.audioAddedAt,
        replacementRetryAt: request.audioReplacementRetryAt,
      }
}

/** A patch to one format's columns, named without the format prefix. */
type FormatPatch = Partial<{
  status: FormatStatus
  progress: number
  bytesDone: number
  progressAt: number | null
  addedAt: number | null
  replacementRetryAt: number | null
  reused: boolean
  error: string | null
}>

function prefixed(
  format: RequestFormat,
  patch: FormatPatch,
): BookRequestUpdate {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(patch)) {
    out[`${format}${key[0]?.toUpperCase()}${key.slice(1)}`] = value
  }
  return out
}

const FORMAT_NAMES: Record<RequestFormat, string> = {
  ebook: "Ebook",
  audio: "Audiobook",
}

/** The folder a request's download is saved to, under the seed root. */
export function seedFolderFor(
  release: ChosenRelease,
  infohash: string,
): string {
  return `${release.source}/${infohash}`
}

/**
 * Resolve a path the adapter reported inside the seed root, refusing any
 * that would point outside it.
 */
function inSeedDir(seedDir: string, ...parts: string[]): string {
  const path = resolve(seedDir, ...parts)
  if (!pathBelongsTo(seedDir, path)) {
    throw new DeliveryError(
      `The download reports a path outside the seed folder`,
      false,
    )
  }
  return path
}

/** How far one request's own files are, in a torrent that may hold more. */
export function selectionProgress(
  torrent: TorrentStatus,
  selection: ReleaseFile[] | null,
): {
  progress: number
  bytesDone: number
  /** Some chosen file is left out of the download. */
  unwanted: boolean
  /** Some chosen file is not in the torrent at all. */
  missing: boolean
} {
  const whole = {
    progress: torrent.progress,
    bytesDone: torrent.bytesDone,
    unwanted: false,
    missing: false,
  }
  // Wanting a whole torrent that another request trimmed means all its files.
  const chosen =
    selection ??
    (torrent.files.some((file) => file.wanted === false) ? torrent.files : null)
  if (!chosen) return whole
  const byPath = new Map(torrent.files.map((file) => [file.path, file]))
  const mine = chosen.map((file) => byPath.get(file.path))
  if (mine.some((file) => !file)) return { ...whole, missing: true }
  const files = mine.filter((file) => !!file)
  const unwanted = files.some((file) => file.wanted === false)
  // An adapter that reports no per-file progress only has the torrent's own.
  if (files.some((file) => file.progress === undefined)) {
    return { ...whole, unwanted }
  }
  const total = files.reduce((sum, file) => sum + file.size, 0)
  const done = files.reduce(
    (sum, file) => sum + file.size * (file.progress ?? 0),
    0,
  )
  const complete =
    torrent.state !== "checking" &&
    torrent.state !== "error" &&
    files.every((file) => file.size === 0 || file.progress === 1)
  return {
    progress: complete ? 1 : total ? Math.min(done / total, 0.999999) : 0,
    bytesDone: Math.round(done),
    unwanted,
    missing: false,
  }
}

/** Where a finished download is imported from. */
export type DeliveryPlan = {
  /** The ebook file, or the folder holding the audiobook's tracks. */
  path: string
  /**
   * The book's tracks, when other books' tracks share that folder: a folder
   * is imported whole, so these are copied apart first.
   */
  apart: string[] | null
  /** The ebook is a Kindle file, converted to EPUB before it is imported. */
  convert: boolean
}

/** The Kindle file Calibre converts best: AZW3, then MOBI, then the rest. */
function kindlePreference(path: string): number {
  return KINDLE_TYPES.indexOf(
    path.slice(path.lastIndexOf(".") + 1).toLowerCase(),
  )
}

/**
 * The file or folder to import for a finished download: the chosen files
 * when the request took one book out of a collection.
 */
export function deliverySource(
  seedDir: string,
  format: RequestFormat,
  torrent: TorrentStatus,
  selection: ReleaseFile[] | null = null,
): DeliveryPlan {
  if (torrent.folder === null) {
    throw new DeliveryError(
      "The download keeps its files outside the seed folder",
      false,
    )
  }
  const root = inSeedDir(seedDir, torrent.folder)

  const chosen = selection && new Set(selection.map((file) => file.path))
  const files = chosen
    ? torrent.files.filter((file) => chosen.has(file.path))
    : torrent.files

  if (format === "ebook") {
    const [epub] = files
      .filter((file) => EPUB_FILE.test(file.path))
      .toSorted((a, b) => b.size - a.size)
    if (epub) {
      return { path: inSeedDir(root, epub.path), apart: null, convert: false }
    }
    const [kindle] = files
      .filter((file) => KINDLE_FILE.test(file.path))
      .toSorted(
        (a, b) =>
          kindlePreference(a.path) - kindlePreference(b.path) ||
          b.size - a.size,
      )
    if (!kindle) {
      throw new DeliveryError("The download has no EPUB or Kindle file", false)
    }
    return { path: inSeedDir(root, kindle.path), apart: null, convert: true }
  }

  const tracks = files.filter((file) => isAudioFile(file.path))
  if (!tracks.length) {
    throw new DeliveryError("The download has no audio files", false)
  }
  // The deepest folder holding every track, so disc sub-folders come along.
  const dirs = tracks.map((track) =>
    dirname(inSeedDir(root, track.path)).split(sep),
  )
  const [first = []] = dirs
  let shared = first.length
  for (const dir of dirs) {
    let i = 0
    while (i < shared && dir[i] === first[i]) i++
    shared = i
  }
  // Every track is inside the download's folder, so this never goes above it.
  const folder = first.slice(0, shared).join(sep)
  const sharesFolder =
    !!chosen &&
    torrent.files.some(
      (file) =>
        isAudioFile(file.path) &&
        !chosen.has(file.path) &&
        inSeedDir(root, file.path).startsWith(`${folder}${sep}`),
    )
  return {
    path: folder,
    apart: sharesFolder
      ? tracks.map((track) => inSeedDir(root, track.path))
      : null,
    convert: false,
  }
}

/**
 * Copy a book's tracks out of a folder it shares with other books. A copy
 * left by an earlier attempt is kept when every track is there in full, so
 * a retried import does not copy the book again.
 */
async function setApart(plan: DeliveryPlan, folder: string): Promise<string> {
  const tracks = (plan.apart ?? []).map((track) => ({
    track,
    target: join(folder, relative(plan.path, track)),
  }))
  const sizes = await Promise.all(
    tracks.map(async ({ track, target }) => {
      const [source, copy] = await Promise.all([
        stat(track),
        stat(target).catch(() => null),
      ])
      return copy?.size === source.size
    }),
  )
  if (sizes.every(Boolean)) return folder
  await rm(folder, { recursive: true, force: true })
  for (const { track, target } of tracks) {
    await mkdir(dirname(target), { recursive: true })
    await copyFile(track, target)
  }
  return folder
}

/** Remove a book's copy, and its download's folder once nothing else is in it. */
async function dropStaging(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true })
  await rmdir(dirname(folder)).catch(() => undefined)
}

const ALIGN_STATUS_BY_JOB: Record<JobStatus, AlignStatus> = {
  QUEUED: "queued",
  RUNNING: "syncing",
  PAUSED: "paused",
  DONE: "done",
  ERROR: "failed",
  CANCELED: "failed",
}

export class RequestEngine {
  private readonly now: () => number
  private readonly stagingDir: string
  private readonly retries = new Map<
    string,
    {
      requestUuid: BookRequest["uuid"]
      infohash: string | null
      at: number
      delay: number
    }
  >()

  constructor(private readonly deps: EngineDeps) {
    this.now = deps.now ?? Date.now
    this.stagingDir = deps.stagingDir ?? join(CACHE_DIR, "request-staging")
  }

  /** Convert a Kindle download to EPUB in the book's own staging folder. */
  private async convert(source: string, staging: string): Promise<string> {
    const converter =
      this.deps.converter === undefined
        ? kindleConverter()
        : this.deps.converter
    if (!converter) {
      throw new DeliveryError(
        "The download is in a Kindle format, and this server can't convert it",
        false,
      )
    }
    return await convertKindleBook(converter, source, staging)
  }

  private async update(
    request: BookRequest,
    patch: BookRequestUpdate,
    event?: RequestEventInput,
  ): Promise<BookRequest> {
    return await updateBookRequest(request.uuid, patch, event)
  }

  /**
   * Record a milestone before sending it: a crash in between loses one
   * notification, never sends two. The Home card shows the same state.
   */
  private async reach(
    request: BookRequest,
    milestone: Milestone,
  ): Promise<BookRequest> {
    if (request.notified.includes(milestone)) return request
    const updated = await this.update(request, {
      notified: [...request.notified, milestone],
    })
    try {
      await this.deps.notify(updated, milestone)
    } catch (error) {
      logger.warn({
        msg: "Failed to send a book request notification",
        requestUuid: request.uuid,
        milestone,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    return updated
  }

  /** Advance every open request by whatever steps are possible now. */
  async tick(): Promise<void> {
    const requests = await getOpenBookRequests()
    if (this.retries.size) {
      const open = new Set(requests.map((request) => request.uuid))
      for (const [key, retry] of this.retries) {
        if (!open.has(retry.requestUuid)) this.retries.delete(key)
      }
    }
    await this.sweepStaging(requests)
    if (!requests.length) return

    const hashes = new Set<string>()
    for (const request of requests) {
      for (const format of ["ebook", "audio"] as const) {
        const fields = formatFields(request, format)
        if (
          fields.infohash &&
          ["downloading", "stalled", "importing"].includes(fields.status)
        ) {
          hashes.add(fields.infohash)
        }
      }
    }

    let torrents: Map<string, TorrentStatus> | null = null
    try {
      const statuses = await this.deps.adapter.status([...hashes])
      torrents = new Map(statuses.map((status) => [status.infohash, status]))
    } catch (error) {
      logger.warn({
        msg: "Could not read download status; downloads wait for the next check",
        error: error instanceof Error ? error.message : String(error),
      })
    }

    for (const request of requests) {
      try {
        await this.advance(request, torrents)
      } catch (error) {
        logger.error({
          msg: "Failed to advance a book request",
          requestUuid: request.uuid,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  /**
   * One pass over one request. Every step reads the stored state first and
   * is safe to repeat, so a pass interrupted anywhere is finished by the next.
   */
  async advance(
    initial: BookRequest,
    torrents: Map<string, TorrentStatus> | null,
  ): Promise<BookRequest> {
    if (!torrents) return await this.advanceSync(initial)
    let request = initial
    for (const format of ["ebook", "audio"] as const) {
      const key = `${request.uuid}:${format}`
      const infohash = request[`${format}Infohash`]
      const retry = this.retries.get(key)
      if (retry && retry.infohash !== infohash) this.retries.delete(key)
      else if (retry && this.now() < retry.at) continue
      try {
        request = await this.advanceDownload(request, format, torrents)
        request = await this.advanceImport(request, format, torrents)
        if (
          this.retries.delete(key) &&
          request[`${format}Status`] === "downloading" &&
          request[`${format}Error`]
        ) {
          request = await this.update(
            request,
            prefixed(format, { error: null }),
          )
        }
      } catch (error) {
        if (
          !(error instanceof AdapterError) &&
          request[`${format}Status`] !== "importing"
        ) {
          throw error
        }
        const previous = this.retries.get(key)
        const delay = Math.min(
          previous ? previous.delay * 2 : 15_000,
          30 * 60_000,
        )
        this.retries.set(key, {
          requestUuid: request.uuid,
          infohash,
          at: this.now() + delay,
          delay,
        })
        const message = error instanceof Error ? error.message : String(error)
        logger.warn({
          msg: "Retrying book request format later",
          requestUuid: request.uuid,
          format,
          error: message,
          retryMs: delay,
        })
        request = await this.update(
          request,
          prefixed(format, { error: message }),
          request[`${format}Status`] === "importing" &&
            request[`${format}Error`] !== message
            ? {
                kind: `${format}-import-retrying`,
                message: `${FORMAT_NAMES[format]}: could not be added yet (${message}); trying again`,
              }
            : undefined,
        )
      }
    }
    return await this.advanceSync(request)
  }

  private async advanceDownload(
    request: BookRequest,
    format: RequestFormat,
    torrents: Map<string, TorrentStatus>,
  ): Promise<BookRequest> {
    const fields = formatFields(request, format)
    if (fields.status !== "downloading" && fields.status !== "stalled") {
      return request
    }
    const name = FORMAT_NAMES[format]
    if (!fields.release || !fields.infohash) {
      return await this.failFormat(
        request,
        format,
        `${name}: no release chosen`,
      )
    }
    const now = this.now()
    const infohash = fields.infohash
    const torrent = torrents.get(infohash)
    const ref: ReleaseRef = {
      source: fields.release.source,
      id: fields.release.id,
      kind: format,
    }
    const folder = seedFolderFor(fields.release, infohash)
    const selection = fields.release.selection ?? null
    // Every file the household wants from this torrent; null for all of it,
    // or every path when a whole download was trimmed for another request.
    const wanted = async (): Promise<string[] | "all" | null> => {
      const union = selection ? await getWantedFiles(infohash) : null
      if (union) return union
      return torrent?.files.some((file) => file.wanted === false) ? "all" : null
    }
    // The adapter refusing this add (not a passing failure) will refuse it
    // again: the format fails instead of asking the source every check.
    const add = async () => {
      try {
        return await this.deps.adapter.add(
          ref,
          infohash,
          folder,
          await wanted(),
        )
      } catch (error) {
        if (error instanceof AdapterError && error.permanent) return error
        throw error
      }
    }

    if (!torrent) {
      // Not in the download client: never added, or added before a crash
      // and lost. Seeders go stale, so check again right before adding.
      let refusal: string | null = null
      try {
        if ((await this.deps.adapter.inspect(ref)).seeders < 1)
          refusal = "No one is sharing this version right now"
      } catch (error) {
        if (!(error instanceof AdapterError && error.permanent)) throw error
        refusal = error.message
      }
      if (refusal !== null) {
        request = await this.update(
          request,
          prefixed(format, {
            status: "choosing",
            error: refusal,
          }),
          {
            kind: `${format}-choosing`,
            message: `${name}: ${refusal}; pick another`,
          },
        )
        return await this.reach(request, `${format}-choosing`)
      }
      const added = await add()
      if (added instanceof AdapterError) {
        return await this.failFormat(
          request,
          format,
          `${name}: ${added.message}`,
        )
      }
      return await this.update(
        request,
        prefixed(format, {
          addedAt: fields.addedAt ?? now,
          progressAt: now,
          reused: added.alreadyPresent,
          error: null,
        }),
        {
          kind: `${format}-added`,
          message: added.alreadyPresent
            ? `${name}: already downloading, using that copy`
            : `${name}: download started`,
        },
      )
    }

    const own = selectionProgress(torrent, selection)
    if (own.missing) {
      return await this.failFormat(
        request,
        format,
        `${name}: the download no longer holds this book's files`,
      )
    }
    // The client gave up on it (usually a storage problem): waiting will not
    // finish it, so the reader can pick another version now.
    if (torrent.state === "error" && own.progress < 1) {
      return await this.failFormat(
        request,
        format,
        `${name}: the download stopped with an error`,
      )
    }
    // Nothing here pauses a download, so a paused one is an add the adapter
    // did not finish setting up; adding again is safe and finishes it. A book
    // from a collection another request started is added to its download.
    if ((torrent.state === "paused" && own.progress < 1) || own.unwanted) {
      const added = await add()
      if (added instanceof AdapterError) {
        return await this.failFormat(
          request,
          format,
          `${name}: ${added.message}`,
        )
      }
    }
    // In the client although this request never added it (another request's
    // download, or a lost response to our own add): it costs no new download.
    const firstSeen: FormatPatch =
      fields.addedAt === null ? { addedAt: now, reused: true } : {}

    if (own.progress >= 1) {
      return await this.update(
        request,
        prefixed(format, {
          status: "importing",
          progress: 1,
          bytesDone: own.bytesDone,
          progressAt: now,
          ...firstSeen,
          error: null,
        }),
        { kind: `${format}-downloaded`, message: `${name}: download finished` },
      )
    }

    if (own.bytesDone > fields.bytesDone) {
      return await this.update(
        request,
        prefixed(format, {
          status: "downloading",
          progress: own.progress,
          bytesDone: own.bytesDone,
          progressAt: now,
          replacementRetryAt: null,
          ...firstSeen,
          error: null,
        }),
        fields.status === "stalled"
          ? { kind: `${format}-resumed`, message: `${name}: downloading again` }
          : undefined,
      )
    }

    // Waiting its turn in the client's queue is not a stall: no one has been
    // asked for data yet, and a replacement would wait in the same queue. The
    // 30 minutes start once the client runs it.
    if (torrent.state === "queued") {
      const held = fields.progressAt ?? fields.addedAt ?? now
      return now - held >= QUEUED_CLOCK_MS || fields.addedAt === null
        ? await this.update(
            request,
            prefixed(format, { progressAt: now, ...firstSeen }),
          )
        : request
    }

    const since = fields.progressAt ?? fields.addedAt ?? now
    const becameStalled =
      fields.status === "downloading" && now - since >= STALL_MS
    const retryDue =
      fields.status === "stalled" &&
      fields.replacementRetryAt !== null &&
      now >= fields.replacementRetryAt
    if (becameStalled || retryDue) {
      const replacement = await replaceStalledRelease(
        request,
        format,
        this.deps.adapter,
      ).catch((err: unknown) => {
        logger.warn(
          { err, requestUuid: request.uuid, format },
          "Could not find a replacement for the stalled download",
        )
        return err instanceof AdapterError && !err.permanent ? "retry" : null
      })
      if (replacement && replacement !== "retry") {
        await this.deps
          .notifyReplacement?.(replacement, format)
          .catch((err: unknown) => {
            logger.warn(
              { err, requestUuid: request.uuid, format },
              "Failed to notify reader of automatic replacement",
            )
          })
        return replacement
      }
      const replacementRetryAt = replacement === "retry" ? now + STALL_MS : null
      if (retryDue) {
        request = await this.update(
          request,
          prefixed(format, { replacementRetryAt }),
        )
        return replacement === "retry"
          ? request
          : await this.reach(request, `${format}-stalled`)
      }
      request = await this.update(
        request,
        prefixed(format, {
          status: "stalled",
          replacementRetryAt,
          ...firstSeen,
          error: torrent.seedersConnected
            ? `No new data for 30 minutes from the ${torrent.seedersConnected} sharing it`
            : "No new data for 30 minutes; no one is sharing it right now",
        }),
        {
          kind: `${format}-stalled`,
          message: torrent.seedersConnected
            ? `${name}: download stalled`
            : `${name}: download stalled, no one is sharing it right now`,
        },
      )
      return replacement === "retry"
        ? request
        : await this.reach(request, `${format}-stalled`)
    }

    if (fields.addedAt === null) {
      return await this.update(request, prefixed(format, firstSeen))
    }
    return request
  }

  private async advanceImport(
    request: BookRequest,
    format: RequestFormat,
    torrents: Map<string, TorrentStatus>,
  ): Promise<BookRequest> {
    const fields = formatFields(request, format)
    if (fields.status !== "importing" || !fields.infohash) return request
    const torrent = torrents.get(fields.infohash)
    if (!torrent) return request

    const name = FORMAT_NAMES[format]
    const selection = fields.release?.selection ?? null
    // where this book's own copy is made: its tracks set apart from a shared
    // folder, or its Kindle file converted to EPUB
    const staging = this.stagingFolder(fields.infohash, selection ?? [])
    try {
      const plan = deliverySource(this.deps.seedDir, format, torrent, selection)
      const source = plan.apart
        ? await setApart(plan, staging)
        : plan.convert
          ? await this.convert(plan.path, staging)
          : plan.path
      const delivered = await deliverFormat({
        bookUuid: request.bookUuid,
        collectionUuid: request.collectionUuid,
        userId: request.userId,
        format: format === "ebook" ? "ebook" : "audiobook",
        source,
      })
      await dropStaging(staging)
      request = await this.update(
        request,
        {
          ...prefixed(format, { status: "ready", error: null }),
          bookUuid: delivered.bookUuid,
        },
        {
          kind: `${format}-ready`,
          message:
            delivered.outcome === "joined-existing"
              ? `${name}: already in the library, added to your shelf`
              : `${name}: ready`,
        },
      )
      return await this.reach(request, "readable")
    } catch (error) {
      if (error instanceof DeliveryError && !error.retryable) {
        await dropStaging(staging)
        return await this.failFormat(
          request,
          format,
          `${name}: ${error.message}`,
        )
      }
      throw error
    }
  }

  /**
   * Remove copies set apart for imports no open request still waits for: a
   * request dismissed mid-import leaves its copy behind otherwise.
   */
  private async sweepStaging(requests: BookRequest[]): Promise<void> {
    const keep = new Set(
      requests.flatMap((request) =>
        (["ebook", "audio"] as const).flatMap((format) => {
          const fields = formatFields(request, format)
          return fields.status === "importing" && fields.infohash
            ? [
                this.stagingFolder(
                  fields.infohash,
                  fields.release?.selection ?? [],
                ),
              ]
            : []
        }),
      ),
    )
    try {
      for (const hash of await readdir(this.stagingDir).catch(() => [])) {
        const folder = join(this.stagingDir, hash)
        for (const book of await readdir(folder)) {
          const copy = join(folder, book)
          if (!keep.has(copy)) await rm(copy, { recursive: true, force: true })
        }
        if (!(await readdir(folder)).length)
          await rm(folder, { recursive: true })
      }
    } catch (error) {
      logger.warn({
        msg: "Could not clear copies set apart for book requests",
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  /**
   * A folder named for the download and the book: the same book from the
   * same collection always lands in the same place, so a second reader's
   * request finds the first import. A whole download has no selection.
   */
  private stagingFolder(infohash: string, selection: ReleaseFile[]): string {
    const book = createHash("sha256")
      .update(
        selection
          .map((file) => file.path)
          .toSorted()
          .join("\n"),
      )
      .digest("hex")
      .slice(0, 16)
    return join(this.stagingDir, infohash, book)
  }

  private async failFormat(
    request: BookRequest,
    format: RequestFormat,
    message: string,
  ): Promise<BookRequest> {
    const updated = await this.update(
      request,
      prefixed(format, { status: "failed", error: message }),
      { kind: `${format}-failed`, message },
    )
    return await this.reach(updated, `${format}-failed`)
  }

  /**
   * Once every requested format is in and the book has both an ebook and an
   * audiobook (one may have been on it already), follow the book's sync: the
   * one this request queued, an active one, or a new one. A sync that failed
   * or was cancelled is not queued again; retrying is the reader's call.
   *
   * A request stays on the Home card when it is done, offering the book,
   * until the reader opens or dismisses it.
   */
  private async advanceSync(request: BookRequest): Promise<BookRequest> {
    const wanted = [request.ebookStatus, request.audioStatus].filter(
      (status) => status !== "none",
    )
    if (!wanted.every((status) => status === "ready")) return request
    if (request.alignStatus === "done") return request

    let jobUuid = request.alignJobUuid
    let status: AlignStatus | null = null

    const followingRepair = request.alignStatus === "failed"
    if (followingRepair) {
      const latest = await getLatestJobForBook(request.bookUuid, "book_align")
      if (!latest || latest.uuid === jobUuid) return request
      const previous = jobUuid ? await getJob(jobUuid) : null
      // The latest-job lookup breaks timestamp ties by insertion order.
      // If the old job is gone, ignore jobs that predate the failed request.
      if (
        previous
          ? latest.createdAt < previous.createdAt
          : latest.createdAt <= request.updatedAt
      ) {
        return request
      }
      jobUuid = latest.uuid
      status = ALIGN_STATUS_BY_JOB[latest.status]
    } else if (jobUuid) {
      const job = await getJob(jobUuid)
      if (job) status = ALIGN_STATUS_BY_JOB[job.status]
      else jobUuid = null
    }

    const book = await getBook(request.bookUuid)
    if (!isPresent(book?.ebook) || !isPresent(book?.audiobook)) return request

    if (!jobUuid) {
      const latest = await getLatestJobForBook(request.bookUuid, "book_align")
      if (isPresent(book?.readaloud)) {
        status = "done"
      } else if (latest) {
        jobUuid = latest.uuid
        status = ALIGN_STATUS_BY_JOB[latest.status]
      } else {
        const job = await enqueueBookAlign(request.bookUuid, false)
        jobUuid = job.uuid
        status = ALIGN_STATUS_BY_JOB[job.status]
      }
    }

    if (status === null) return request
    if (status === "done" && !isPresent(book?.readaloud)) return request
    if (status === request.alignStatus && jobUuid === request.alignJobUuid) {
      return request
    }

    const event: Partial<Record<AlignStatus, RequestEventInput>> = {
      queued: { kind: "sync-queued", message: "Narration sync queued" },
      syncing: { kind: "sync-started", message: "Syncing narration" },
      paused: { kind: "sync-paused", message: "Narration sync paused" },
      done: { kind: "sync-done", message: "Read-along ready" },
      failed: { kind: "sync-failed", message: "Narration sync failed" },
    }
    request = await this.update(
      request,
      {
        alignJobUuid: jobUuid,
        alignStatus: status,
        ...(followingRepair && {
          notified: request.notified.filter(
            (milestone) =>
              milestone !== "sync-failed" && milestone !== "synced",
          ),
        }),
      },
      event[status],
    )
    if (status === "done") return await this.reach(request, "synced")
    if (status === "failed") return await this.reach(request, "sync-failed")
    return request
  }
}
