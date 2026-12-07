import { type Insertable, type Selectable, type Updateable, sql } from "kysely"

import { type RequestFormat } from "@/requests/types"
import { type UUID } from "@/uuid"

import { db } from "./connection"
import { type DB } from "./schema"

export type BookRequest = Selectable<DB["bookRequest"]>
export type BookRequestEvent = Selectable<DB["bookRequestEvent"]>

/** Columns stored as JSON text; callers pass and get the parsed values. */
type JsonColumn =
  | "input"
  | "chosenWork"
  | "ebookRelease"
  | "audioRelease"
  | "notified"

export type NewBookRequest = Omit<
  Insertable<DB["bookRequest"]>,
  JsonColumn | "uuid" | "createdAt" | "updatedAt"
> &
  Pick<BookRequest, "input" | "chosenWork"> &
  Partial<Pick<BookRequest, "ebookRelease" | "audioRelease">>

export type BookRequestUpdate = Omit<
  Updateable<DB["bookRequest"]>,
  JsonColumn | "uuid" | "userId" | "createdAt" | "updatedAt"
> &
  Partial<Pick<BookRequest, JsonColumn>>

/** A plain-language line in a request's history. */
export type RequestEventInput = { kind: string; message: string }

/** Now, in the same text format as SQLite's CURRENT_TIMESTAMP. */
export function sqlNow(): string {
  return new Date()
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d+Z$/, "")
}

function serialize(
  values: BookRequestUpdate | NewBookRequest,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...values }
  for (const key of [
    "input",
    "chosenWork",
    "ebookRelease",
    "audioRelease",
    "notified",
  ] as const) {
    const value = (values as Partial<Pick<BookRequest, JsonColumn>>)[key]
    if (value !== undefined && value !== null) {
      out[key] = JSON.stringify(value)
    }
  }
  return out
}

export async function createBookRequest(
  request: NewBookRequest,
  event: RequestEventInput,
): Promise<BookRequest> {
  return await db.transaction().execute(async (tr) => {
    const row = await tr
      .insertInto("bookRequest")
      .values(serialize(request) as Insertable<DB["bookRequest"]>)
      .returningAll()
      .executeTakeFirstOrThrow()
    await tr
      .insertInto("bookRequestEvent")
      .values({ requestUuid: row.uuid, ...event })
      .execute()
    // A request from a recommendation closes that pick, for the same reader only.
    const recommendationUuid = request.input.recommendationUuid
    if (recommendationUuid) {
      await tr
        .updateTable("recommendation")
        .set({ state: "requested", requestUuid: row.uuid, stateAt: sqlNow() })
        .where("uuid", "=", recommendationUuid)
        .where("userId", "=", request.userId)
        .execute()
    }
    return row
  })
}

export async function getBookRequest(uuid: UUID): Promise<BookRequest | null> {
  return (
    (await db
      .selectFrom("bookRequest")
      .selectAll()
      .where("uuid", "=", uuid)
      .executeTakeFirst()) ?? null
  )
}

/** Requests are private: every read for a reader filters on their id. */
export async function getBookRequestsForUser(
  userId: UUID,
  options: { open?: boolean } = {},
): Promise<BookRequest[]> {
  return await db
    .selectFrom("bookRequest")
    .selectAll()
    .where("userId", "=", userId)
    .$if(!!options.open, (qb) => qb.where("closedAt", "is", null))
    .orderBy("createdAt", "desc")
    .orderBy("uuid", "desc")
    .execute()
}

export async function getOpenBookRequests(): Promise<BookRequest[]> {
  return await db
    .selectFrom("bookRequest")
    .selectAll()
    .where("closedAt", "is", null)
    .orderBy("createdAt", "asc")
    .orderBy(sql`rowid`, "asc")
    .execute()
}

/**
 * Hide a reader's requests from their Home, or show them there again. Only
 * their own requests change, and never `closedAt`: a hidden request keeps
 * downloading, importing, syncing and notifying.
 */
export async function setRequestsHiddenFromHome(
  userId: UUID,
  uuids: UUID[],
  hidden: boolean,
): Promise<void> {
  if (!uuids.length) return
  await db
    .updateTable("bookRequest")
    .set({ hiddenFromHomeAt: hidden ? sqlNow() : null })
    .where("userId", "=", userId)
    .where("uuid", "in", uuids)
    .execute()
}

/** Apply a change and record why, in one transaction. */
export async function updateBookRequest(
  uuid: UUID,
  patch: BookRequestUpdate,
  event?: RequestEventInput,
  displaced?: Omit<Insertable<DB["bookRequestDownload"]>, "requestUuid">,
): Promise<BookRequest> {
  return await db.transaction().execute(async (tr) => {
    const row = await tr
      .updateTable("bookRequest")
      .set(serialize(patch) as Updateable<DB["bookRequest"]>)
      .where("uuid", "=", uuid)
      .returningAll()
      .executeTakeFirstOrThrow()
    if (displaced) {
      await tr
        .insertInto("bookRequestDownload")
        .values({ requestUuid: uuid, ...displaced })
        .execute()
    }
    if (event) {
      await tr
        .insertInto("bookRequestEvent")
        .values({ requestUuid: uuid, ...event })
        .execute()
    }
    return row
  })
}

export async function getBookRequestEvents(
  requestUuid: UUID,
): Promise<BookRequestEvent[]> {
  return await db
    .selectFrom("bookRequestEvent")
    .selectAll()
    .where("requestUuid", "=", requestUuid)
    .orderBy(sql`rowid`, "asc")
    .execute()
}

export async function countAutomaticSwitches(
  uuid: UUID,
  format: RequestFormat,
): Promise<number> {
  const row = await db
    .selectFrom("bookRequestEvent")
    .select(({ fn }) => fn.countAll<number>().as("count"))
    .where("requestUuid", "=", uuid)
    .where("kind", "=", `${format}-auto-switched`)
    .executeTakeFirstOrThrow()
  return row.count
}

export function getDisplacedDownloadHashes(uuid: UUID, format: RequestFormat) {
  return db
    .selectFrom("bookRequestDownload")
    .select("infohash")
    .where("requestUuid", "=", uuid)
    .where("format", "=", format)
    .execute()
}

/**
 * Every file the household's requests want from one torrent, so a second
 * book taken from a collection adds to the first instead of replacing it.
 * Null when some request wants the whole torrent.
 */
export async function getWantedFiles(
  infohash: string,
): Promise<string[] | null> {
  const [rows, displaced] = await Promise.all([
    db
      .selectFrom("bookRequest")
      .select([
        "ebookInfohash",
        "ebookRelease",
        "audioInfohash",
        "audioRelease",
      ])
      .where((eb) =>
        eb.or([
          eb("ebookInfohash", "=", infohash),
          eb("audioInfohash", "=", infohash),
        ]),
      )
      .execute(),
    db
      .selectFrom("bookRequestDownload")
      .select("release")
      .where("infohash", "=", infohash)
      .execute(),
  ])
  const paths = new Set<string>()
  for (const { release } of displaced) {
    if (!release.selection) return null
    for (const file of release.selection) paths.add(file.path)
  }
  for (const row of rows) {
    for (const release of [
      row.ebookInfohash === infohash ? row.ebookRelease : null,
      row.audioInfohash === infohash ? row.audioRelease : null,
    ]) {
      if (!release) continue
      if (!release.selection) return null
      for (const file of release.selection) paths.add(file.path)
    }
  }
  return paths.size ? [...paths].toSorted() : null
}
