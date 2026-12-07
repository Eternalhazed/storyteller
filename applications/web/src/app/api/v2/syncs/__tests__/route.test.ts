import { randomUUID } from "node:crypto"

import { type Insertable } from "kysely"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { setupTestDb, type TestDbContext } from "@/__tests__/harness/testDb"
import { PUT as putHidden } from "@/app/api/v2/activity/hidden/route"
import { GET } from "@/app/api/v2/syncs/route"
import { type DB } from "@/database/schema"
import { type ReaderSync } from "@/syncs"
import { type UUID } from "@/uuid"

const readerId = randomUUID()
const otherReaderId = randomUUID()
const readerToken = randomUUID()
const otherReaderToken = randomUUID()
const createdAt = "2026-01-01 00:00:00"

let ctx: TestDbContext
let shelfUuid: UUID

beforeEach(async () => {
  ctx = setupTestDb()
  const { uuid: userPermissionUuid } = await ctx.db
    .insertInto("userPermission")
    .values({ bookRead: true })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  await ctx.db
    .insertInto("user")
    .values(
      [readerId, otherReaderId].map((id) => ({
        id,
        email: `${id}@example.com`,
        userPermissionUuid,
      })),
    )
    .execute()
  const expires = new Date(Date.now() + 60_000)
  await ctx.db
    .insertInto("session")
    .values([
      { userId: readerId, sessionToken: readerToken, expires },
      { userId: otherReaderId, sessionToken: otherReaderToken, expires },
    ])
    .execute()
  const shelf = await ctx.db
    .insertInto("collection")
    .values({ name: "Other reader's shelf", public: false })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  shelfUuid = shelf.uuid
  await ctx.db
    .insertInto("collectionToUser")
    .values({ collectionUuid: shelfUuid, userId: otherReaderId })
    .execute()
})

afterEach(() => {
  ctx[Symbol.dispose]()
})

async function book(title: string): Promise<UUID> {
  const { uuid } = await ctx.db
    .insertInto("book")
    .values({ title, assetDir: title })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  return uuid
}

function position(bookUuid: UUID, userId = readerId) {
  return ctx.db
    .insertInto("position")
    .values({
      bookUuid,
      userId,
      locator: JSON.stringify({ href: "chapter.xhtml", type: "text/html" }),
      timestamp: 1,
    })
    .execute()
}

function request(bookUuid: UUID, userId: UUID, closed: boolean) {
  return ctx.db
    .insertInto("bookRequest")
    .values({
      bookUuid,
      userId,
      closedAt: closed ? createdAt : null,
      kind: "add_format",
      collectionUuid: shelfUuid,
      input: JSON.stringify({ sourceBookUuid: bookUuid }),
      chosenWork: JSON.stringify({ title: "Requested title", authors: [] }),
    })
    .execute()
}

function job(
  bookUuid: UUID,
  values: Partial<
    Pick<Insertable<DB["job"]>, "type" | "status" | "error">
  > = {},
) {
  return ctx.db
    .insertInto("job")
    .values({ bookUuid, type: "book_align", createdAt, ...values })
    .execute()
}

function readaloud(
  bookUuid: UUID,
  status: Insertable<DB["readaloud"]>["status"],
  stageProgress = 0,
) {
  return ctx.db
    .insertInto("readaloud")
    .values({ bookUuid, status, currentStage: "SYNC_CHAPTERS", stageProgress })
    .execute()
}

function get(token?: string) {
  return GET(
    new NextRequest("http://localhost/api/v2/syncs", {
      ...(token && { headers: { Authorization: `Bearer ${token}` } }),
    }),
    { params: Promise.resolve({}) },
  )
}

async function list(token = readerToken): Promise<ReaderSync[]> {
  const response = await get(token)
  expect(response?.status).toBe(200)
  const result = (await response?.json()) as { syncs: ReaderSync[] }
  return result.syncs
}

describe("GET /api/v2/syncs", () => {
  it("requires authentication", async () => {
    expect((await get())?.status).toBe(401)
  })

  it("shows only visible books with reader activity and leaves open requests to Requests", async () => {
    const started = await book("Started by reader")
    const modern = await book("Started on current client")
    const requested = await book("Previously requested by reader")
    const open = await book("Open request for reader")
    const other = await book("Started and requested by another reader")
    const hidden = await book("Access revoked after reader started")
    const untracked = await book("No reader activity")

    await position(started)
    await request(started, otherReaderId, false)
    await ctx.db
      .insertInto("progression")
      .values({
        userId: readerId,
        bookUuid: modern,
        format: "ebook",
        deviceId: "test-device",
        deviceName: "Test device",
        modified: new Date(createdAt.replace(" ", "T") + "Z"),
        progression: 0.1,
      })
      .execute()
    await request(requested, readerId, true)
    await position(open)
    await request(open, readerId, true)
    await request(open, readerId, false)
    await position(other, otherReaderId)
    await request(other, otherReaderId, true)
    await position(hidden)
    await request(hidden, readerId, true)
    await ctx.db
      .insertInto("bookToCollection")
      .values({ bookUuid: hidden, collectionUuid: shelfUuid })
      .execute()
    for (const uuid of [
      started,
      modern,
      requested,
      open,
      other,
      hidden,
      untracked,
    ]) {
      await job(uuid)
    }

    expect((await list()).map((sync) => sync.bookUuid)).toEqual([
      requested,
      started,
      modern,
    ])
    expect((await list(otherReaderToken)).map((sync) => sync.bookUuid)).toEqual(
      [other],
    )
  })

  it("prefers active jobs, suppresses aligned books, and does not revive stale errors", async () => {
    const running = await book("Running")
    const paused = await book("Paused")
    const aligned = await book("Already aligned")
    const stale = await book("Canceled after failure")
    const failed = await book("Failed")
    for (const uuid of [running, paused, aligned, stale, failed]) {
      await position(uuid)
    }

    await job(running, { status: "RUNNING" })
    await job(running, { status: "ERROR", error: "Not the active job" })
    await job(paused, { status: "PAUSED" })
    await readaloud(aligned, "ALIGNED")
    await job(aligned, { status: "RUNNING" })
    await readaloud(stale, "ERROR")
    await job(stale, { status: "ERROR", error: "Stale failure" })
    await job(stale, { status: "CANCELED" })
    await job(failed, { status: "ERROR", error: "Alignment failed" })
    await job(failed, { type: "book_xray", status: "RUNNING" })

    const syncs = await list()
    expect(
      syncs.map(({ bookUuid, status, error }) => ({ bookUuid, status, error })),
    ).toEqual([
      { bookUuid: running, status: "syncing", error: null },
      { bookUuid: paused, status: "paused", error: null },
      { bookUuid: failed, status: "failed", error: "Alignment failed" },
    ])
  })

  it("falls back to legacy read-alongs and clamps progress above one", async () => {
    const failed = await book("Legacy failure")
    const processing = await book("Legacy in progress")
    const queued = await book("Legacy queued")
    for (const uuid of [failed, processing, queued]) {
      await position(uuid)
    }
    await readaloud(failed, "ERROR", 1.1)
    await readaloud(processing, "PROCESSING", 0.5)
    await readaloud(queued, "QUEUED")

    const syncs = await list()
    expect(syncs).toMatchObject([
      { bookUuid: processing, status: "syncing", error: null },
      { bookUuid: queued, status: "queued", error: null },
      { bookUuid: failed, status: "failed", error: null, coverPath: null },
    ])
    const legacyFailure = syncs.find((sync) => sync.bookUuid === failed)
    expect(legacyFailure?.overall).toBeGreaterThan(0)
    expect(legacyFailure?.overall).toBeLessThanOrEqual(1)
  })

  it("uses book-scoped cover paths, falling back to the audio cover", async () => {
    const ebook = await book("Ebook cover")
    const audio = await book("Audio cover")
    for (const uuid of [ebook, audio]) {
      await position(uuid)
      await job(uuid)
    }
    const { uuid: coverImageUuid } = await ctx.db
      .insertInto("image")
      .values({
        sha256: "a".repeat(64),
        mimeType: "image/png",
        width: 1,
        height: 1,
        byteSize: 1,
      })
      .returning("uuid")
      .executeTakeFirstOrThrow()
    await ctx.db
      .insertInto("ebook")
      .values({ bookUuid: ebook, coverImageUuid, filepath: "book.epub" })
      .execute()
    await ctx.db
      .insertInto("audiobook")
      .values({ bookUuid: audio, coverImageUuid, filepath: "book.m4b" })
      .execute()

    expect(await list()).toMatchObject([
      { bookUuid: audio, coverPath: `/api/v2/books/${audio}/cover?audio=true` },
      { bookUuid: ebook, coverPath: `/api/v2/books/${ebook}/cover` },
    ])
  })
})

describe("PUT /api/v2/activity/hidden for syncs", () => {
  function hide(
    hidden: boolean,
    syncs: { bookUuid: UUID; jobUuid: UUID | null }[],
    token = readerToken,
  ) {
    return putHidden(
      new NextRequest("http://localhost/api/v2/activity/hidden", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ hidden, syncs }),
      }),
      { params: Promise.resolve({}) },
    )
  }

  it("hides the sync the reader saw from their Home only, until a newer sync or Undo", async () => {
    const syncing = await book("Syncing")
    await position(syncing)
    await position(syncing, otherReaderId)
    await job(syncing, { status: "RUNNING" })
    const [shown] = await list()
    expect(shown).toMatchObject({ hiddenFromHome: false })
    expect(shown?.jobUuid).toBeTruthy()

    expect((await hide(true, [shown!]))?.status).toBe(204)
    expect(await list()).toMatchObject([
      { bookUuid: syncing, status: "syncing", hiddenFromHome: true },
    ])
    expect(await list(otherReaderToken)).toMatchObject([
      { hiddenFromHome: false },
    ])

    // a newer sync of the book is news again
    await ctx.db
      .updateTable("job")
      .set({ status: "ERROR" })
      .where("bookUuid", "=", syncing)
      .execute()
    await ctx.db
      .insertInto("job")
      .values({
        bookUuid: syncing,
        type: "book_align",
        status: "QUEUED",
        createdAt: "2026-01-02 00:00:00",
      })
      .execute()
    expect(await list()).toMatchObject([{ hiddenFromHome: false }])

    const [again] = await list()
    await hide(true, [again!])
    expect(await list()).toMatchObject([{ hiddenFromHome: true }])
    await hide(false, [again!])
    expect(await list()).toMatchObject([{ hiddenFromHome: false }])
  })

  it("ignores books the reader can't see", async () => {
    const hiddenBook = await book("Not yours")
    await ctx.db
      .insertInto("bookToCollection")
      .values({ bookUuid: hiddenBook, collectionUuid: shelfUuid })
      .execute()
    await position(hiddenBook, otherReaderId)
    await job(hiddenBook, { status: "RUNNING" })
    await hide(true, [{ bookUuid: hiddenBook, jobUuid: null }])
    expect(
      await ctx.db.selectFrom("homeHiddenSync").selectAll().execute(),
    ).toEqual([])
  })
})
