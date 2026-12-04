import { randomUUID } from "node:crypto"

import {
  type BookRequest,
  type RequestEventInput,
  createBookRequest,
  getBookRequest,
  sqlNow,
  updateBookRequest,
} from "@/database/bookRequests"
import { getBook } from "@/database/books"
import { db } from "@/database/connection"
import { getUserSettings, setUserSetting } from "@/database/userSettings"
import { type UUID } from "@/uuid"
import { repairReadaloud } from "@/work/readaloudRepair"

import { type AcquisitionAdapter, type ReleaseRef } from "./adapter"
import {
  HOUSEHOLD_DAILY_DOWNLOADS,
  downloadReservation,
  downloadsOverLimit,
} from "./downloadBudget"
import { annotateRelease, isRecommendable } from "./ranking"
import {
  type ChosenRelease,
  type ChosenWork,
  type Release,
  type ReleaseFile,
  type RequestFormat,
  type RequestInput,
  type RequestKind,
} from "./types"

const REQUEST_COLLECTION_SETTING = "requestCollection"
const AUTO_REPLACE_STALLED_SETTING = "autoReplaceStalled"

/** A request the server refuses, with a reason the app can show. */
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message)
    this.name = "RequestError"
  }
}

async function isPrivateMember(
  userId: UUID,
  collectionUuid: UUID,
): Promise<boolean> {
  const row = await db
    .selectFrom("collection")
    .innerJoin(
      "collectionToUser",
      "collectionToUser.collectionUuid",
      "collection.uuid",
    )
    .select("collection.uuid")
    .where("collection.uuid", "=", collectionUuid)
    .where("collectionToUser.userId", "=", userId)
    .where("collection.public", "=", false)
    .executeTakeFirst()
  return !!row
}

/**
 * The collection a reader's requested books are filed into. It must be a
 * private collection they are a member of, so a request never puts a book on
 * anyone else's shelf. Null when unset or no longer valid.
 */
export async function getRequestCollection(userId: UUID): Promise<UUID | null> {
  const settings = await getUserSettings(userId)
  const value = settings[REQUEST_COLLECTION_SETTING]
  if (typeof value !== "string") return null
  return (await isPrivateMember(userId, value as UUID)) ? (value as UUID) : null
}

export async function requireRequestCollection(userId: UUID): Promise<UUID> {
  const collectionUuid = await getRequestCollection(userId)
  if (!collectionUuid) {
    throw new RequestError(
      "Choose the shelf your requested books go on first",
      409,
      "no-collection",
    )
  }
  return collectionUuid
}

export async function setRequestCollection(
  userId: UUID,
  collectionUuid: UUID,
): Promise<void> {
  if (!(await isPrivateMember(userId, collectionUuid))) {
    throw new RequestError(
      "Requested books can only go into a private collection you belong to",
      400,
      "invalid-collection",
    )
  }
  await setUserSetting(userId, REQUEST_COLLECTION_SETTING, collectionUuid)
}

export async function getAutoReplaceStalled(userId: UUID): Promise<boolean> {
  return (await getUserSettings(userId))[AUTO_REPLACE_STALLED_SETTING] === true
}

export async function setAutoReplaceStalled(
  userId: UUID,
  enabled: boolean,
): Promise<void> {
  await setUserSetting(userId, AUTO_REPLACE_STALLED_SETTING, enabled)
}

export function toChosenRelease(
  release: Release & { selection: ReleaseFile[] | null },
): ChosenRelease {
  return {
    source: release.source,
    id: release.id,
    kind: release.kind,
    title: release.title,
    seeders: release.seeders,
    size: release.size,
    facts: release.facts,
    selection: release.selection,
  }
}

export type InspectedRelease = Release & {
  infohash: string
  selection: ReleaseFile[] | null
}

/** Start another version without forgetting the torrent already added to the client. */
export function recordReleaseSwitch(
  request: BookRequest,
  format: RequestFormat,
  fresh: InspectedRelease,
  event: RequestEventInput,
): Promise<BookRequest> {
  const infohash = request[`${format}Infohash`]
  const addedAt = request[`${format}AddedAt`]
  const release = request[`${format}Release`]
  const displaced =
    infohash && addedAt !== null && release
      ? {
          format,
          infohash,
          addedAt,
          reused: request[`${format}Reused`],
          release: JSON.stringify(release),
        }
      : undefined
  const chosen = toChosenRelease(fresh)
  return updateBookRequest(
    request.uuid,
    format === "ebook"
      ? {
          ebookStatus: "downloading",
          ebookRelease: chosen,
          ebookInfohash: fresh.infohash,
          ebookProgress: 0,
          ebookBytesDone: 0,
          ebookProgressAt: null,
          ebookReplacementRetryAt: null,
          ebookAddedAt: null,
          ebookReused: false,
          ebookError: null,
          closedAt: null,
        }
      : {
          audioStatus: "downloading",
          audioRelease: chosen,
          audioInfohash: fresh.infohash,
          audioProgress: 0,
          audioBytesDone: 0,
          audioProgressAt: null,
          audioReplacementRetryAt: null,
          audioAddedAt: null,
          audioReused: false,
          audioError: null,
          closedAt: null,
        },
    event,
    displaced,
  )
}

/**
 * Fresh details for a chosen release, and the files to take when it is a
 * collection; refuses one nobody is sharing or one that cannot be this book.
 */
export async function inspectChosen(
  adapter: AcquisitionAdapter,
  ref: ReleaseRef,
  work: ChosenWork,
  automatic = false,
): Promise<InspectedRelease> {
  const fresh = await adapter.inspect(ref)
  if (fresh.seeders < 1) {
    throw new RequestError(
      `No one is sharing the chosen ${ref.kind === "ebook" ? "ebook" : "audiobook"} right now`,
      409,
      `no-seeders-${ref.kind}`,
    )
  }
  if (!fresh.infohash) {
    throw new RequestError(
      "The download source did not identify the release",
      502,
      "no-infohash",
    )
  }
  // The reader's app only offers what the search allowed; judge it again
  // with the fresh file list rather than trust the choice.
  const judged = annotateRelease(fresh, work)
  if (
    judged.excluded ||
    (automatic && (fresh.kind !== ref.kind || !isRecommendable(judged)))
  ) {
    throw new RequestError(
      `That version can't be used: ${judged.excluded ?? "different title or author"}`,
      409,
      `excluded-${ref.kind}`,
    )
  }
  return { ...fresh, infohash: fresh.infohash, selection: judged.selection }
}

/**
 * Check the household limit for new downloads. Both halves of a pair are
 * counted together, so a pair is never half-added for lack of room.
 */
async function reserveDownloads(hashes: string[], now: number): Promise<void> {
  const used = await downloadsOverLimit(hashes, now)
  if (used !== null) {
    throw new RequestError(
      `The household has used ${used} of ${HOUSEHOLD_DAILY_DOWNLOADS} downloads today`,
      429,
      "daily-limit",
    )
  }
}

export type CreateRequestInput = {
  kind: RequestKind
  input: RequestInput
  work: ChosenWork
  ebook?: ReleaseRef | null
  audio?: ReleaseRef | null
  /** For `add_format`: the book on the reader's shelf that lacks a format. */
  bookUuid?: UUID | null
}

export async function createRequest(
  userId: UUID,
  body: CreateRequestInput,
  adapter: AcquisitionAdapter,
  now = Date.now(),
): Promise<BookRequest> {
  const chosen = { ebook: body.ebook ?? null, audio: body.audio ?? null }
  if (!chosen.ebook && !chosen.audio) {
    throw new RequestError(
      "Choose an ebook, an audiobook or both",
      400,
      "empty",
    )
  }
  for (const format of ["ebook", "audio"] as const) {
    const ref = chosen[format]
    if (ref && ref.kind !== format) {
      throw new RequestError(
        `The ${format} choice is the wrong kind`,
        400,
        "kind",
      )
    }
  }

  const collectionUuid = await requireRequestCollection(userId)

  let bookUuid: UUID = randomUUID()
  if (body.kind === "add_format") {
    if (!body.bookUuid || !(await getBook(body.bookUuid, userId))) {
      throw new RequestError("That book is not on your shelf", 404, "no-book")
    }
    bookUuid = body.bookUuid
  }

  const ebook = chosen.ebook
    ? await inspectChosen(adapter, chosen.ebook, body.work)
    : null
  const audio = chosen.audio
    ? await inspectChosen(adapter, chosen.audio, body.work)
    : null

  await downloadReservation.lock()
  try {
    await reserveDownloads(
      [ebook?.infohash, audio?.infohash].filter((hash) => !!hash) as string[],
      now,
    )
    return await createBookRequest(
      {
        userId,
        kind: body.kind,
        input: body.input,
        chosenWork: body.work,
        bookUuid,
        collectionUuid,
        ebookStatus: ebook ? "downloading" : "none",
        ebookRelease: ebook ? toChosenRelease(ebook) : null,
        ebookInfohash: ebook?.infohash ?? null,
        audioStatus: audio ? "downloading" : "none",
        audioRelease: audio ? toChosenRelease(audio) : null,
        audioInfohash: audio?.infohash ?? null,
      },
      { kind: "requested", message: `Requested ${body.work.title}` },
    )
  } finally {
    downloadReservation.unlock()
  }
}

/** A request the reader owns, or a refusal that says nothing about it. */
export async function getOwnRequest(
  userId: UUID,
  uuid: UUID,
): Promise<BookRequest> {
  const request = await getBookRequest(uuid)
  if (!request) throw new RequestError("No such request", 404, "not-found")
  if (request.userId !== userId) {
    throw new RequestError(
      "This request belongs to another account",
      403,
      "other-account",
    )
  }
  return request
}

/**
 * Pick another release for one format: after its seeders dropped to zero, or
 * to replace a stalled download. The stalled torrent is never removed; it
 * finishes on its own if a seeder returns.
 */
export async function chooseRelease(
  userId: UUID,
  uuid: UUID,
  format: RequestFormat,
  ref: ReleaseRef,
  adapter: AcquisitionAdapter,
  now = Date.now(),
): Promise<BookRequest> {
  const request = await getOwnRequest(userId, uuid)
  requireAnotherRelease(request, format)
  if (ref.kind !== format) {
    throw new RequestError(
      `The ${format} choice is the wrong kind`,
      400,
      "kind",
    )
  }
  const fresh = await inspectChosen(adapter, ref, request.chosenWork)

  await downloadReservation.lock()
  try {
    const current = await getOwnRequest(userId, uuid)
    requireAnotherRelease(current, format)
    await reserveDownloads([fresh.infohash], now)
    const name = format === "ebook" ? "Ebook" : "Audiobook"
    return await recordReleaseSwitch(current, format, fresh, {
      kind: `${format}-chosen`,
      message: `${name}: another version chosen`,
    })
  } finally {
    downloadReservation.unlock()
  }
}

function requireAnotherRelease(
  request: BookRequest,
  format: RequestFormat,
): void {
  if (
    !["choosing", "stalled", "failed", "none"].includes(
      request[`${format}Status`],
    )
  ) {
    throw new RequestError(
      "That format is already on its way",
      409,
      "not-choosing",
    )
  }
}

/** Queue the sync again after it failed or was cancelled. */
export async function retrySync(
  userId: UUID,
  uuid: UUID,
): Promise<{ request: BookRequest; message: string }> {
  const request = await getOwnRequest(userId, uuid)
  if (request.alignStatus !== "failed") {
    throw new RequestError(
      "This narration sync no longer needs a retry.",
      409,
      "not-failed",
    )
  }
  const result = await repairReadaloud(request.bookUuid, userId, {
    reason: "sync-failed",
  })
  if (!result) {
    throw new RequestError("That book is not on your shelf", 404, "no-book")
  }
  if (result.outcome === "unavailable" && result.limitReached) {
    throw new RequestError(result.message, 429, "daily-limit")
  }
  if (result.outcome !== "repairing") {
    throw new RequestError(
      result.message,
      409,
      result.outcome === "unavailable" ? "repair-unavailable" : "not-failed",
    )
  }
  const updated = await updateBookRequest(
    uuid,
    {
      alignJobUuid: result.jobUuid,
      alignStatus: "queued",
      notified: request.notified.filter(
        (milestone) => milestone !== "sync-failed" && milestone !== "synced",
      ),
      closedAt: null,
    },
    { kind: "sync-retried", message: result.message },
  )
  return { request: updated, message: result.message }
}

/** Take a request off the Home card. Its history stays. */
export async function dismissRequest(
  userId: UUID,
  uuid: UUID,
): Promise<BookRequest> {
  const request = await getOwnRequest(userId, uuid)
  if (request.closedAt) return request
  return await updateBookRequest(
    uuid,
    { closedAt: sqlNow() },
    { kind: "dismissed", message: "Dismissed" },
  )
}
