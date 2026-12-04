import assert from "node:assert"
import { randomUUID } from "node:crypto"
import { join, resolve } from "node:path"

import { NextRequest } from "next/server"
import { describe, expect, it, vi } from "vitest"

import {
  seedBooks,
  type TestDbContext,
  setupTestDb,
} from "@/__tests__/harness/testDb"
import {
  GET as getRequestConfig,
  PUT as putRequestConfig,
} from "@/app/api/v2/requests/config/route"
import { POST as requestSeries } from "@/app/api/v2/requests/series/route"
import {
  GET as getAutomation,
  PUT as putAutomation,
} from "@/app/api/v2/series/[uuid]/automation/route"
import { DeliveryError } from "@/assets/library/deliver"
import {
  type SeriesBatchResponse,
  type SeriesSummaryBook,
} from "@/catalog/seriesSummaryTypes"
import {
  type BookRequest,
  countRequestDownloads,
  createBookRequest,
  getBookRequest,
  getBookRequestEvents,
  getBookRequestsForUser,
  sqlNow,
  updateBookRequest,
} from "@/database/bookRequests"
import { updateBook } from "@/database/books"
import { createJob, updateJob } from "@/database/jobs"
import { getSeries } from "@/database/series"
import { updateSeriesAutomation } from "@/database/seriesAutomation"
import { saveSeriesSummary } from "@/database/seriesCatalogs"
import {
  privateShelf,
  seedLibraryBook,
  seedReader,
} from "@/recommendations/__tests__/fixtures"
import {
  type AcquisitionAdapter,
  AdapterError,
  HttpAcquisitionAdapter,
} from "@/requests/adapter"
import { HOUSEHOLD_DAILY_DOWNLOADS } from "@/requests/downloadBudget"
import {
  RequestEngine,
  STALL_MS,
  deliverySource,
  selectionProgress,
} from "@/requests/engine"
import { runSeriesAutomation } from "@/requests/seriesAutomation"
import {
  RequestError,
  createRequest,
  dismissRequest,
  getOwnRequest,
  setAutoReplaceStalled,
  setRequestCollection,
} from "@/requests/service"
import {
  type Milestone,
  type Release,
  type TorrentStatus,
  type RequestFormat,
} from "@/requests/types"
import { type UUID } from "@/uuid"

vi.mock("@/work/seriesLookup", () => ({
  lookUpSeriesForNewBook: () => Promise.resolve(),
}))

const SEED = resolve("/seed")

function release(id: string, kind: Release["kind"], seeders = 5): Release {
  return {
    source: "src",
    id,
    kind,
    title: id,
    authors: [],
    seeders,
    size: 100,
    infohash: id
      .padEnd(40, "0")
      .slice(0, 40)
      .replace(/[^0-9a-f]/g, "0"),
    files: null,
    facts: {
      narrators: null,
      abridged: null,
      dramatized: null,
      language: null,
      fileTypes: null,
      bitrateKbps: null,
      durationSeconds: null,
      pack: null,
      series: null,
      publishedYear: null,
    },
  }
}

/** A download client held in memory; tests set each torrent's state. */
class MemoryAdapter implements AcquisitionAdapter {
  releases = new Map<string, Release>()
  torrents = new Map<string, TorrentStatus>()
  added: string[] = []

  constructor(releases: Release[]) {
    for (const each of releases) this.releases.set(each.id, each)
  }

  search() {
    return Promise.resolve([...this.releases.values()])
  }

  inspect(ref: { id: string }) {
    const found = this.releases.get(ref.id)
    if (!found) throw new Error("unknown release")
    return Promise.resolve(found)
  }

  /** The files each add asked for; null for the whole torrent. */
  addedFiles: (string[] | "all" | null)[] = []

  add(
    ref: { id: string },
    infohash: string,
    folder: string,
    files?: string[] | "all" | null,
  ) {
    const alreadyPresent = this.torrents.has(infohash)
    const before = this.torrents.get(infohash)?.files ?? []
    this.added.push(infohash)
    this.addedFiles.push(files ?? null)
    this.torrents.set(infohash, {
      infohash,
      progress: 0,
      bytesDone: 0,
      seedersConnected: 0,
      state: "downloading",
      folder,
      files: (this.releases.get(ref.id)?.files ?? []).map((file) => ({
        ...file,
        progress: before.find((each) => each.path === file.path)?.progress ?? 0,
        wanted: !files || files === "all" || files.includes(file.path),
      })),
    })
    return Promise.resolve({ infohash, alreadyPresent })
  }

  status(infohashes: string[]) {
    return Promise.resolve(
      infohashes.flatMap((hash) => {
        const torrent = this.torrents.get(hash)
        return torrent ? [torrent] : []
      }),
    )
  }
}

function household(ctx: TestDbContext) {
  const users = [randomUUID(), randomUUID()] as [UUID, UUID]
  for (const userId of users) {
    const permission = randomUUID()
    ctx.sqlite
      .prepare(`INSERT INTO user_permission (uuid, book_read) VALUES (?, 1)`)
      .run(permission)
    ctx.sqlite
      .prepare(
        `INSERT INTO "user" (id, user_permission_uuid, email) VALUES (?, ?, ?)`,
      )
      .run(userId, permission, `${userId}@example.com`)
  }
  return users
}

function giveShelf(ctx: TestDbContext, userId: UUID, isPublic = false) {
  const shelf = randomUUID()
  ctx.sqlite
    .prepare(`INSERT INTO collection (uuid, name, public) VALUES (?, ?, ?)`)
    .run(shelf, `Shelf ${shelf}`, isPublic ? 1 : 0)
  ctx.sqlite
    .prepare(
      `INSERT INTO collection_to_user (user_id, collection_uuid) VALUES (?, ?)`,
    )
    .run(userId, shelf)
  return shelf
}

function engine(adapter: AcquisitionAdapter, clock: { now: number }) {
  const sent: Milestone[] = []
  const switched: RequestFormat[] = []
  return {
    sent,
    switched,
    engine: new RequestEngine({
      adapter,
      seedDir: SEED,
      notify: (_request: BookRequest, milestone: Milestone) => {
        sent.push(milestone)
        return Promise.resolve()
      },
      notifyReplacement: (_request, format) => {
        switched.push(format)
        return Promise.resolve()
      },
      now: () => clock.now,
    }),
  }
}

async function requestEbook(
  userId: UUID,
  adapter: AcquisitionAdapter,
  id = "e1",
) {
  return await createRequest(
    userId,
    {
      kind: "title",
      input: { text: "Book" },
      work: { title: "Book", authors: [] },
      ebook: { source: "src", id, kind: "ebook" },
    },
    adapter,
  )
}

describe("series automation", () => {
  it("requests only the started book's successor, once, and honors a dismissal", async () => {
    using ctx = setupTestDb()
    const reader = seedReader(ctx, "reader")
    const shelf = privateShelf(ctx, reader)
    await setRequestCollection(reader, shelf)
    const started = seedLibraryBook(ctx, {
      shelf,
      title: "First Watch",
      author: seriesAuthor,
      reader,
      status: "Reading",
      series: { name: seriesName, position: 7 },
    })
    const [series] = await getSeries(reader)
    assert.ok(series)
    const now = new Date()
    const books = [
      catalogBook(1, "First Watch"),
      catalogBook(2, "Middle Watch"),
      catalogBook(3, "Last Watch"),
    ]
    const summary = {
      uuid: series.uuid,
      status: "found",
      checkedAt: now.toISOString(),
      titleMatches: { [started]: 1 },
      books,
    } as const
    await saveSeriesSummary(summary)
    await updateSeriesAutomation(
      reader,
      series.uuid,
      { keepNextReady: true },
      now,
    )
    const adapter = new MemoryAdapter([
      catalogRelease("e2", "ebook", "Middle Watch"),
      catalogRelease("a2", "audio", "Middle Watch"),
      catalogRelease("e3", "ebook", "Last Watch"),
      catalogRelease("a3", "audio", "Last Watch"),
    ])
    expect(await runSeriesAutomation(adapter, now)).toBe(1)
    expect(await runSeriesAutomation(adapter, now)).toBe(0)
    const [request] = await getBookRequestsForUser(reader)
    assert.ok(request)
    expect(request.input.position).toBe(2)
    expect(
      await ctx.db
        .selectFrom("userNotification")
        .select(["channel", "title", "body", "data"])
        .execute(),
    ).toEqual([
      {
        channel: "requests",
        title: "Getting Middle Watch",
        body: "So it's ready when you finish the one before.",
        data: { requestUuid: request.uuid },
      },
    ])
    await dismissRequest(reader, request.uuid)
    expect(await runSeriesAutomation(adapter, now)).toBe(0)
    const notStarted = seedLibraryBook(ctx, {
      shelf,
      title: "Middle Watch",
      author: seriesAuthor,
      series: { name: seriesName, position: 2 },
    })
    await saveSeriesSummary({
      ...summary,
      titleMatches: { ...summary.titleMatches, [notStarted]: 2 },
    })
    expect(await runSeriesAutomation(adapter, now)).toBe(0)
    expect(
      (await getBookRequestsForUser(reader)).map(({ input }) => input.position),
    ).toEqual([2])

    // The next book does not need a Reading flag if a client synced progress.
    await ctx.db
      .insertInto("progression")
      .values({
        userId: reader,
        bookUuid: notStarted,
        deviceId: "test-reader",
        deviceName: "Test reader",
        format: "ebook",
        modified: now,
        progression: 0,
      })
      .execute()
    expect(await runSeriesAutomation(adapter, now)).toBe(0)
    await ctx.db
      .updateTable("progression")
      .set({ progression: 0.1 })
      .where("bookUuid", "=", notStarted)
      .execute()
    expect(await runSeriesAutomation(adapter, now)).toBe(1)
    expect(
      (await getBookRequestsForUser(reader))
        .map(({ input }) => input.position)
        .toSorted(),
    ).toEqual([2, 3])
  })

  it("does not skip an unreleased successor even when a later book is released", async () => {
    using ctx = setupTestDb()
    const reader = seedReader(ctx, "reader")
    const shelf = privateShelf(ctx, reader)
    await setRequestCollection(reader, shelf)
    const first = seedLibraryBook(ctx, {
      shelf,
      title: "First Watch",
      author: seriesAuthor,
      reader,
      status: "Reading",
      series: { name: seriesName, position: 1 },
    })
    const [series] = await getSeries(reader)
    assert.ok(series)
    const now = new Date()
    await updateSeriesAutomation(
      reader,
      series.uuid,
      { keepNextReady: true },
      now,
    )
    await saveSeriesSummary({
      uuid: series.uuid,
      status: "found",
      checkedAt: now.toISOString(),
      titleMatches: { [first]: 1 },
      books: [
        catalogBook(1, "First Watch"),
        catalogBook(2, "Not Yet", false),
        catalogBook(3, "Last Watch"),
      ],
    })
    const adapter = new MemoryAdapter([
      catalogRelease("e3", "ebook", "Last Watch"),
    ])
    expect(await runSeriesAutomation(adapter, now)).toBe(0)
    expect(await getBookRequestsForUser(reader)).toEqual([])
  })

  it("alerts a reader to choose when a newly released book cannot be downloaded, and advances the release check", async () => {
    using ctx = setupTestDb()
    const reader = seedReader(ctx, "reader")
    const shelf = privateShelf(ctx, reader)
    await setRequestCollection(reader, shelf)
    const first = seedLibraryBook(ctx, {
      shelf,
      title: "First Watch",
      author: seriesAuthor,
      series: { name: seriesName, position: 1 },
    })
    const [series] = await getSeries(reader)
    assert.ok(series)
    const now = new Date("2026-01-04T04:00:00Z")
    await updateSeriesAutomation(
      reader,
      series.uuid,
      { getNewReleases: true },
      new Date("2026-01-02"),
    )
    await saveSeriesSummary({
      uuid: series.uuid,
      status: "found",
      checkedAt: now.toISOString(),
      titleMatches: { [first]: 1 },
      books: [
        catalogBook(1, "First Watch"),
        { ...catalogBook(2, "New Watch"), releaseDate: "2026-01-03" },
      ],
    })
    const adapter = new MemoryAdapter([])
    const search = vi
      .spyOn(adapter, "search")
      .mockRejectedValue(
        new AdapterError("Search cannot handle this work", 400),
      )
    expect(await runSeriesAutomation(adapter, now)).toBe(1)
    const [request] = await getBookRequestsForUser(reader)
    assert.ok(request)
    expect(request).toMatchObject({
      ebookStatus: "choosing",
      audioStatus: "choosing",
    })
    expect(
      await ctx.db
        .selectFrom("userNotification")
        .select(["channel", "title", "body", "data"])
        .execute(),
    ).toEqual([
      {
        channel: "requests",
        title: "New Watch needs your pick",
        body: "No suitable version could be picked for you. You can choose one.",
        data: { requestUuid: request.uuid },
      },
    ])
    // With no open request and a stale opt-out, this run could duplicate it if the watermark hadn't advanced.
    await updateBookRequest(request.uuid, { closedAt: "2026-01-04 04:00:00" })
    expect(await runSeriesAutomation(adapter, new Date("2026-03-04"))).toBe(0)
    expect(search).toHaveBeenCalledTimes(2)
  })

  it("queues newly released books from a daily snapshot without AI or an active reading status", async () => {
    using ctx = setupTestDb()
    const reader = seedReader(ctx, "reader")
    const shelf = privateShelf(ctx, reader)
    await setRequestCollection(reader, shelf)
    const own = seedLibraryBook(ctx, {
      shelf,
      title: "First Watch",
      author: seriesAuthor,
      series: { name: seriesName, position: 1 },
    })
    const [series] = await getSeries(reader)
    assert.ok(series)
    await updateSeriesAutomation(
      reader,
      series.uuid,
      { getNewReleases: true },
      new Date("2026-01-02"),
    )
    const now = new Date("2026-01-04T04:00:00Z")
    await saveSeriesSummary({
      uuid: series.uuid,
      status: "found",
      checkedAt: now.toISOString(),
      titleMatches: { [own]: 1 },
      books: [
        catalogBook(1, "First Watch"),
        catalogBook(2, "An older release"),
        { ...catalogBook(3, "New Watch"), releaseDate: "2026-01-03" },
        catalogBook(4, "Future Watch", false),
      ],
    })
    const adapter = new MemoryAdapter([
      catalogRelease("e3", "ebook", "New Watch"),
    ])
    expect(await runSeriesAutomation(adapter, now)).toBe(1)
    const [request] = await getBookRequestsForUser(reader)
    assert.ok(request)
    expect(request.input.position).toBe(3)
    expect(
      await ctx.db
        .selectFrom("userNotification")
        .select(["channel", "title", "body", "data"])
        .execute(),
    ).toEqual([
      {
        channel: "requests",
        title: "Getting New Watch",
        body: "It just came out.",
        data: { requestUuid: request.uuid },
      },
    ])
    await dismissRequest(reader, request.uuid)
    expect(await runSeriesAutomation(adapter, new Date("2026-03-04"))).toBe(0)
    expect(await getBookRequestsForUser(reader)).toHaveLength(1)
  })

  it("keeps per-series settings private, supports partial updates, and defaults stalled replacement off", async () => {
    using ctx = setupTestDb()
    const reader = seedReader(ctx, "reader")
    const guest = seedReader(ctx, "guest")
    const shelf = privateShelf(ctx, reader)
    seedLibraryBook(ctx, {
      shelf,
      title: "First Watch",
      author: seriesAuthor,
      series: { name: seriesName, position: 1 },
    })
    const [series] = await getSeries(reader)
    assert.ok(series)
    const session = async (userId: UUID) => {
      const sessionToken = randomUUID()
      await ctx.db
        .insertInto("session")
        .values({
          userId,
          sessionToken,
          expires: new Date(Date.now() + 60_000),
        })
        .execute()
      return { Authorization: `Bearer ${sessionToken}` }
    }
    const headers = await session(reader)
    const guestHeaders = await session(guest)
    const context = { params: Promise.resolve({ uuid: series.uuid }) }
    const url = `http://localhost/api/v2/series/${series.uuid}/automation`
    const defaults = await getAutomation(
      new NextRequest(url, { headers }),
      context,
    )
    expect(await defaults?.json()).toEqual({
      keepNextReady: false,
      getNewReleases: false,
    })
    expect(
      (
        await getAutomation(
          new NextRequest(url, { headers: guestHeaders }),
          context,
        )
      )?.status,
    ).toBe(404)
    for (const body of [{ keepNextReady: true }, { getNewReleases: true }]) {
      const result = await putAutomation(
        new NextRequest(url, {
          method: "PUT",
          headers,
          body: JSON.stringify(body),
        }),
        context,
      )
      expect(result?.status).toBe(200)
    }
    expect(
      await (
        await getAutomation(new NextRequest(url, { headers }), context)
      )?.json(),
    ).toEqual({
      keepNextReady: true,
      getNewReleases: true,
    })
    const configUrl = "http://localhost/api/v2/requests/config"
    const configContext = { params: Promise.resolve({}) }
    expect(
      await (
        await getRequestConfig(
          new NextRequest(configUrl, { headers }),
          configContext,
        )
      )?.json(),
    ).toMatchObject({
      autoReplaceStalled: false,
    })
    expect(
      (
        await putRequestConfig(
          new NextRequest(configUrl, {
            method: "PUT",
            headers,
            body: JSON.stringify({ autoReplaceStalled: true }),
          }),
          configContext,
        )
      )?.status,
    ).toBe(204)
    expect(
      await (
        await getRequestConfig(
          new NextRequest(configUrl, { headers }),
          configContext,
        )
      )?.json(),
    ).toMatchObject({
      autoReplaceStalled: true,
    })
  })
})

const seriesName = "Sea Watch"
const seriesAuthor = "Jane Harbor"

function catalogBook(
  position: number,
  title: string,
  released = true,
): SeriesSummaryBook {
  return {
    position,
    coverUrl: null,
    releaseDate: released ? "2001-01-01" : "2999-01-01",
    released,
    work: {
      title,
      authors: [seriesAuthor],
      series: { name: seriesName, position },
      language: "en",
      ids: { catalog: `test:${position}` },
    },
  }
}

function catalogRelease(
  id: string,
  format: Release["kind"],
  title: string,
  seeders = 5,
): Release {
  return { ...release(id, format, seeders), title, authors: [seriesAuthor] }
}

async function batch(
  ctx: TestDbContext,
  userId: UUID,
  seriesUuid: UUID,
  adapter: AcquisitionAdapter,
  clock: { now: number },
  positions?: number[],
) {
  const token = randomUUID()
  await ctx.db
    .insertInto("session")
    .values({
      userId,
      sessionToken: token,
      expires: new Date(Date.now() + 60_000),
    })
    .execute()
  const run = engine(adapter, clock).engine
  const original = globalThis.bookRequestRuntime
  const runtime: NonNullable<typeof original> = {
    adapter,
    engine: run,
    seedDir: SEED,
    ticking: null,
    asked: 0,
  }
  globalThis.bookRequestRuntime = runtime
  try {
    const response = await requestSeries(
      new NextRequest("http://localhost/api/v2/requests/series", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ seriesUuid, positions }),
      }),
      { params: Promise.resolve({}) },
    )
    assert.ok(response)
    assert.equal(response.status, 201, await response.clone().text())
    return { body: (await response.json()) as SeriesBatchResponse, run }
  } finally {
    await runtime.ticking
    globalThis.bookRequestRuntime = original
  }
}

async function seedQueuedEbook(userId: UUID, shelf: UUID, release: Release) {
  return createBookRequest(
    {
      userId,
      collectionUuid: shelf,
      bookUuid: randomUUID(),
      kind: "gap",
      input: {},
      chosenWork: { title: release.title, authors: release.authors },
      ebookStatus: "waiting",
      ebookRelease: release,
      ebookInfohash: release.infohash,
    },
    { kind: "waiting", message: "Waiting for a download slot" },
  )
}

async function seedSpentDownloads(
  userId: UUID,
  shelf: UUID,
  now: number,
  hashes: string[],
) {
  for (const infohash of hashes) {
    await createBookRequest(
      {
        userId,
        collectionUuid: shelf,
        bookUuid: randomUUID(),
        kind: "title",
        input: {},
        chosenWork: { title: "Previous book", authors: [] },
        ebookStatus: "ready",
        ebookInfohash: infohash,
        ebookAddedAt: now,
        closedAt: sqlNow(),
      },
      { kind: "requested", message: "Requested earlier" },
    )
  }
}

describe("automatic series requests", () => {
  it("moves a permanently refused waiting request to choosing and starts the next one", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    const shelf = giveShelf(ctx, reader)
    const refused = catalogRelease("e1", "ebook", "First Watch")
    const good = catalogRelease("e2", "ebook", "Middle Watch")
    const first = await seedQueuedEbook(reader, shelf, refused)
    const second = await seedQueuedEbook(reader, shelf, good)
    const adapter = new MemoryAdapter([refused, good])
    const message = "Release does not contain the requested format"
    const inspect = adapter.inspect.bind(adapter)
    vi.spyOn(adapter, "inspect").mockImplementation((ref) =>
      ref.id === refused.id
        ? Promise.reject(new AdapterError(message, 422))
        : inspect(ref),
    )
    const { engine: run, sent } = engine(adapter, { now: Date.now() })
    await run.tick()
    expect(await getBookRequest(first.uuid)).toMatchObject({
      ebookStatus: "choosing",
      ebookError: message,
      ebookRelease: null,
    })
    expect((await getBookRequestEvents(first.uuid)).at(-1)?.message).toBe(
      message,
    )
    expect(sent).toEqual(["ebook-choosing"])
    expect(await getBookRequest(second.uuid)).toMatchObject({
      ebookStatus: "downloading",
    })
    expect(adapter.added).toEqual([good.infohash])
  })

  it("keeps a replacement selection while the queue is full without searching every tick", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    const shelf = giveShelf(ctx, reader)
    const stale = catalogRelease("e1", "ebook", "First Watch", 0)
    const fresh = catalogRelease("e2", "ebook", "First Watch")
    assert.ok(stale.infohash)
    const clock = { now: Date.now() }
    await seedSpentDownloads(reader, shelf, clock.now, [
      stale.infohash,
      ...Array.from({ length: HOUSEHOLD_DAILY_DOWNLOADS - 1 }, (_, i) =>
        i.toString(16).padStart(40, "f"),
      ),
    ])
    const queued = await seedQueuedEbook(reader, shelf, stale)
    const adapter = new MemoryAdapter([stale, fresh])
    const search = vi.spyOn(adapter, "search")
    const { engine: run } = engine(adapter, clock)
    await run.tick()
    expect(await getBookRequest(queued.uuid)).toMatchObject({
      ebookStatus: "waiting",
      ebookRelease: { id: fresh.id },
      ebookInfohash: fresh.infohash,
    })
    clock.now += 15_000
    await run.tick()
    expect(search).toHaveBeenCalledTimes(1)
    expect(adapter.added).toEqual([])
    clock.now += 24 * 60 * 60_000
    await run.tick()
    expect(adapter.added).toEqual([fresh.infohash])
  })

  it("skips refused or malformed inspection candidates without aborting the series batch", async () => {
    using ctx = setupTestDb()
    const reader = seedReader(ctx, "reader")
    const shelf = privateShelf(ctx, reader)
    await setRequestCollection(reader, shelf)
    const first = seedLibraryBook(ctx, {
      shelf,
      title: "First Watch",
      author: seriesAuthor,
      series: { name: seriesName, position: 1 },
    })
    const [series] = await getSeries(reader)
    assert.ok(series)
    const clock = { now: Date.now() }
    await saveSeriesSummary({
      uuid: series.uuid,
      status: "found",
      checkedAt: new Date(clock.now).toISOString(),
      titleMatches: { [first]: 1 },
      books: [
        catalogBook(1, "First Watch"),
        catalogBook(2, "Middle Watch"),
        catalogBook(3, "Last Watch"),
      ],
    })
    const adapter = new MemoryAdapter([
      catalogRelease("e1", "ebook", "Middle Watch", 20),
      catalogRelease("e2", "ebook", "Middle Watch", 19),
      catalogRelease("e3", "ebook", "Middle Watch", 18),
      catalogRelease("e4", "ebook", "Middle Watch", 17),
      catalogRelease("e5", "ebook", "Last Watch"),
    ])
    const inspect = adapter.inspect.bind(adapter)
    const badJson = new HttpAcquisitionAdapter(
      "https://example.com",
      "test",
      () => Promise.resolve(new Response("{")),
    )
    const badShape = new HttpAcquisitionAdapter(
      "https://example.com",
      "test",
      () => Promise.resolve(Response.json({ release: {} })),
    )
    vi.spyOn(adapter, "inspect").mockImplementation((ref) => {
      if (ref.id === "e1")
        return Promise.reject(
          new AdapterError("Permission denied for release", 403),
        )
      if (ref.id === "e2" || ref.id === "e3") {
        return (ref.id === "e2" ? badJson : badShape).inspect({
          ...ref,
          source: "src",
          kind: "ebook",
        })
      }
      return inspect(ref)
    })
    const { body } = await batch(ctx, reader, series.uuid, adapter, clock)
    expect(
      body.requests.map(({ ebook }) => [ebook.status, ebook.release?.id]),
    ).toEqual([
      ["downloading", "e4"],
      ["downloading", "e5"],
    ])
  })

  it("queues overflow pairs in request order and replaces a seedless queued release when slots free", async () => {
    using ctx = setupTestDb()
    const reader = seedReader(ctx, "reader")
    const shelf = privateShelf(ctx, reader)
    await setRequestCollection(reader, shelf)
    const first = seedLibraryBook(ctx, {
      shelf,
      title: "First Watch",
      author: seriesAuthor,
      series: { name: seriesName, position: 1 },
    })
    const narrator = await ctx.db
      .insertInto("creator")
      .values({
        name: "Pat Reader",
        fileAs: "Pat Reader",
      })
      .returning("uuid")
      .executeTakeFirstOrThrow()
    await ctx.db
      .insertInto("bookToCreator")
      .values({
        bookUuid: first,
        creatorUuid: narrator.uuid,
        role: "nrt",
      })
      .execute()
    const [series] = await getSeries(reader)
    assert.ok(series)
    const clock = { now: Date.now() }
    const day = 24 * 60 * 60_000
    const expireIn = 60_000
    for (let index = 0; index < HOUSEHOLD_DAILY_DOWNLOADS - 2; index++) {
      await createBookRequest(
        {
          userId: reader,
          collectionUuid: shelf,
          kind: "title",
          input: {},
          chosenWork: { title: `Previous ${index}`, authors: [] },
          bookUuid: randomUUID(),
          ebookStatus: "ready",
          ebookInfohash: index.toString(16).padStart(40, "f"),
          ebookAddedAt: index < 2 ? clock.now - day + expireIn : clock.now,
          closedAt: sqlNow(),
        },
        { kind: "requested", message: "Requested before the batch" },
      )
    }
    await saveSeriesSummary({
      uuid: series.uuid,
      status: "found",
      checkedAt: new Date(clock.now).toISOString(),
      titleMatches: { [first]: 1 },
      books: [
        catalogBook(1, "First Watch"),
        catalogBook(2, "Middle Watch"),
        catalogBook(3, "Last Watch"),
        catalogBook(4, "New Watch"),
      ],
    })
    const preferred = catalogRelease("a3", "audio", "Last Watch")
    preferred.facts.narrators = { value: ["Pat Reader"], source: "field" }
    const adapter = new MemoryAdapter([
      catalogRelease("e2", "ebook", "Middle Watch"),
      catalogRelease("a2", "audio", "Middle Watch"),
      catalogRelease("e3", "ebook", "Last Watch"),
      preferred,
      catalogRelease("b3", "audio", "Last Watch", 20),
      catalogRelease("e4", "ebook", "New Watch"),
      catalogRelease("a4", "audio", "New Watch"),
    ])
    const { body, run } = await batch(ctx, reader, series.uuid, adapter, clock)
    const [immediate, waiting, later] = body.requests
    assert.ok(immediate && waiting && later)
    expect(
      body.requests.map(({ work, ebook, audio }) => [
        work.title,
        ebook.status,
        audio.status,
      ]),
    ).toEqual([
      ["Middle Watch", "downloading", "downloading"],
      ["Last Watch", "waiting", "waiting"],
      ["New Watch", "waiting", "waiting"],
    ])
    expect(waiting.audio.release?.id).toBe("a3")
    expect((await getBookRequest(waiting.uuid))?.collectionUuid).toBe(shelf)
    expect(
      (await getBookRequestEvents(waiting.uuid)).map(({ message }) => message),
    ).toContain("Waiting for a download slot")
    expect(adapter.added).toEqual([
      release("e2", "ebook").infohash,
      release("a2", "audio").infohash,
    ])

    preferred.seeders = 0
    clock.now += expireIn + 1
    await run.tick()
    expect(await getBookRequest(waiting.uuid)).toMatchObject({
      ebookStatus: "downloading",
      audioStatus: "downloading",
      audioRelease: { id: "b3" },
    })
    expect(await getBookRequest(later.uuid)).toMatchObject({
      ebookStatus: "waiting",
      audioStatus: "waiting",
    })
    expect(adapter.added.slice(2)).toEqual([
      release("e3", "ebook").infohash,
      release("b3", "audio").infohash,
    ])

    const finalEbook = adapter.releases.get("e4")
    const finalAudio = adapter.releases.get("a4")
    assert.ok(finalEbook && finalAudio)
    finalEbook.seeders = 0
    finalAudio.seeders = 0
    clock.now += day
    await run.tick()
    expect(await getBookRequest(later.uuid)).toMatchObject({
      ebookStatus: "choosing",
      ebookRelease: null,
      audioStatus: "choosing",
      audioRelease: null,
    })
    expect(adapter.added).toHaveLength(4)
  })

  it("skips owned, requested, unreleased and unknown positions without treating another shelf as owned", async () => {
    using ctx = setupTestDb()
    const reader = seedReader(ctx, "reader")
    const other = seedReader(ctx, "other")
    const shelf = privateShelf(ctx, reader)
    await setRequestCollection(reader, shelf)
    const own = seedLibraryBook(ctx, {
      shelf,
      title: "First Watch",
      author: seriesAuthor,
      series: { name: seriesName, position: 1 },
    })
    const otherShelf = privateShelf(ctx, other)
    const theirs = seedLibraryBook(ctx, {
      shelf: otherShelf,
      title: "Last Watch",
      author: seriesAuthor,
      series: { name: seriesName, position: 3 },
    })
    const [series] = await getSeries(reader)
    assert.ok(series)
    for (const [userId, collectionUuid, title] of [
      [reader, shelf, "Middle Watch"],
      [other, otherShelf, "Last Watch"],
    ] as const) {
      await createBookRequest(
        {
          userId,
          collectionUuid,
          kind: "title",
          input: {},
          chosenWork: { title, authors: [seriesAuthor] },
          bookUuid: randomUUID(),
          ebookStatus: "choosing",
        },
        { kind: "requested", message: "Already requested" },
      )
    }
    const clock = { now: Date.now() }
    await saveSeriesSummary({
      uuid: series.uuid,
      status: "found",
      checkedAt: new Date(clock.now).toISOString(),
      titleMatches: { [own]: 1, [theirs]: 3 },
      books: [
        catalogBook(1, "First Watch"),
        catalogBook(2, "Middle Watch"),
        catalogBook(3, "Last Watch"),
        catalogBook(4, "New Watch", false),
      ],
    })
    const adapter = new MemoryAdapter([
      catalogRelease("e3", "ebook", "Middle Watch"),
      {
        ...catalogRelease("a3", "audio", "Last Watch"),
        authors: ["Another Author"],
      },
    ])
    const { body } = await batch(
      ctx,
      reader,
      series.uuid,
      adapter,
      clock,
      [1, 2, 3, 4, 9],
    )
    expect(body.skipped).toEqual([
      { position: 1, title: "First Watch", reason: "owned" },
      { position: 2, title: "Middle Watch", reason: "requested" },
      { position: 4, title: "New Watch", reason: "unreleased" },
      { position: 9, title: "Book 9", reason: "not-found" },
    ])
    expect(body.requests).toMatchObject([
      {
        work: { title: "Last Watch" },
        ebook: { status: "choosing", release: null },
        audio: { status: "choosing", release: null },
      },
    ])
    expect(adapter.added).toEqual([])
  })
})
describe("requests", () => {
  it("need a private shelf the reader belongs to", async () => {
    using ctx = setupTestDb()
    const [reader, other] = household(ctx)
    const theirs = giveShelf(ctx, other)
    const open = giveShelf(ctx, reader, true)
    const adapter = new MemoryAdapter([release("e1", "ebook")])

    await assert.rejects(requestEbook(reader, adapter), {
      code: "no-collection",
    })
    await assert.rejects(setRequestCollection(reader, theirs), {
      code: "invalid-collection",
    })
    await assert.rejects(setRequestCollection(reader, open), {
      code: "invalid-collection",
    })
  })

  it("refuse a release nobody is sharing", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    await setRequestCollection(reader, giveShelf(ctx, reader))
    const adapter = new MemoryAdapter([release("e1", "ebook", 0)])
    await assert.rejects(requestEbook(reader, adapter), {
      code: "no-seeders-ebook",
    })
  })

  it("stop at the household's daily downloads, counting reused ones free", async () => {
    using ctx = setupTestDb()
    const [reader, other] = household(ctx)
    await setRequestCollection(reader, giveShelf(ctx, reader))
    await setRequestCollection(other, giveShelf(ctx, other))
    const ids = Array.from({ length: HOUSEHOLD_DAILY_DOWNLOADS + 1 }, (_, i) =>
      `${i}`.padStart(2, "0"),
    )
    const adapter = new MemoryAdapter(ids.map((id) => release(id, "ebook")))

    for (const id of ids.slice(0, HOUSEHOLD_DAILY_DOWNLOADS)) {
      await requestEbook(reader, adapter, id)
    }
    await assert.rejects(requestEbook(other, adapter, ids.at(-1)), {
      code: "daily-limit",
    })
    // the same download for the other reader costs nothing
    await requestEbook(other, adapter, ids[0])
  })

  it("are private to the reader who made them", async () => {
    using ctx = setupTestDb()
    const [reader, other] = household(ctx)
    await setRequestCollection(reader, giveShelf(ctx, reader))
    const request = await requestEbook(
      reader,
      new MemoryAdapter([release("e1", "ebook")]),
    )
    await assert.rejects(getOwnRequest(other, request.uuid), (error) => {
      assert.ok(error instanceof RequestError)
      assert.strictEqual(error.status, 403)
      assert.doesNotMatch(error.message, /Book/)
      return true
    })
  })
})

describe("narration sync", () => {
  it("keeps a failed request failed until a newer sync job, then tracks it to a read-along", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    await setRequestCollection(reader, giveShelf(ctx, reader))
    const adapter = new MemoryAdapter([release("e1", "ebook")])
    const request = await requestEbook(reader, adapter)
    const [bookUuid] = seedBooks(ctx, [
      { title: "Book", ebook: "book.epub", audiobook: "book.m4b" },
    ]) as [UUID]
    const addSync = () =>
      createJob({
        type: "book_align",
        bookUuid,
        position: 0,
        restart: false,
        config: null,
      })
    const original = await addSync()
    await updateJob(original.uuid, { status: "ERROR" })
    const { engine: run, sent } = engine(adapter, { now: 0 })
    const ready = await updateBookRequest(request.uuid, {
      bookUuid,
      ebookStatus: "ready",
      alignStatus: "queued",
      alignJobUuid: original.uuid,
    })
    const failed = await run.advance(ready, null)
    assert.equal(failed.alignStatus, "failed")
    assert.equal((await run.advance(failed, null)).alignStatus, "failed")
    assert.equal(
      (await ctx.db.selectFrom("job").select("uuid").execute()).length,
      1,
    )

    const repair = await addSync()
    // A second job can be queued in the same SQLite timestamp second.
    await ctx.db
      .updateTable("job")
      .set({ createdAt: original.createdAt })
      .where("uuid", "=", repair.uuid)
      .execute()
    const queued = await run.advance(failed, null)
    assert.equal(queued.alignJobUuid, repair.uuid)
    assert.equal(queued.alignStatus, "queued")
    await updateJob(repair.uuid, { status: "RUNNING" })
    const syncing = await run.advance(queued, null)
    assert.equal(syncing.alignStatus, "syncing")
    await updateBook(bookUuid, null, {
      readaloud: {
        filepath: "read-along.epub",
        currentStage: "SYNC_CHAPTERS",
        status: "ALIGNED",
      },
    })
    await updateJob(repair.uuid, { status: "DONE" })
    const done = await run.advance(syncing, null)
    assert.equal(done.alignStatus, "done")
    assert.deepEqual(done.notified, ["synced"])
    assert.deepEqual(sent, ["sync-failed", "synced"])
    const events = await getBookRequestEvents(request.uuid)
    for (const kind of ["sync-queued", "sync-started", "sync-done"]) {
      assert.ok(events.some((event) => event.kind === kind))
    }
  })
})

describe("delivery engine", () => {
  it("re-checks seeders right before adding, and asks for another pick at 0", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    await setRequestCollection(reader, giveShelf(ctx, reader))
    const adapter = new MemoryAdapter([release("e1", "ebook")])
    const request = await requestEbook(reader, adapter)

    adapter.releases.set("e1", release("e1", "ebook", 0))
    const { engine: run, sent } = engine(adapter, { now: 0 })
    await run.tick()

    const stored = await getBookRequest(request.uuid)
    assert.strictEqual(stored?.ebookStatus, "choosing")
    assert.deepStrictEqual(adapter.added, [])
    assert.deepStrictEqual(sent, ["ebook-choosing"])
  })

  it("adds a download once, even when the tick runs again", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    await setRequestCollection(reader, giveShelf(ctx, reader))
    const adapter = new MemoryAdapter([release("e1", "ebook")])
    const request = await requestEbook(reader, adapter)
    const { engine: run } = engine(adapter, { now: 0 })

    await run.tick()
    await run.tick()
    assert.deepStrictEqual(adapter.added, [request.ebookInfohash])
    const stored = await getBookRequest(request.uuid)
    assert.strictEqual(
      stored?.ebookAddedAt,
      0,
      "the hash was recorded before adding and the add after it",
    )
  })

  it("adds a paused download again so an interrupted add finishes", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    await setRequestCollection(reader, giveShelf(ctx, reader))
    const adapter = new MemoryAdapter([release("e1", "ebook")])
    const request = await requestEbook(reader, adapter)
    const { engine: run } = engine(adapter, { now: 0 })
    const hash = request.ebookInfohash!

    await run.tick()
    adapter.torrents.set(hash, {
      ...adapter.torrents.get(hash)!,
      state: "paused",
    })
    await run.tick()
    assert.deepStrictEqual(adapter.added, [hash, hash])
    assert.strictEqual(adapter.torrents.get(hash)?.state, "downloading")

    await run.tick()
    assert.deepStrictEqual(adapter.added, [hash, hash], "only while paused")
  })

  it("marks a download stalled after 30 minutes without data, once", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    await setRequestCollection(reader, giveShelf(ctx, reader))
    const adapter = new MemoryAdapter([
      { ...release("e1", "ebook"), title: "Book" },
      { ...release("e2", "ebook"), title: "Book" },
    ])
    const request = await requestEbook(reader, adapter)
    const clock = { now: 1_000 }
    const { engine: run, sent } = engine(adapter, clock)
    const hash = request.ebookInfohash!

    await run.tick() // added
    clock.now += STALL_MS - 1
    await run.tick()
    assert.strictEqual(
      (await getBookRequest(request.uuid))?.ebookStatus,
      "downloading",
    )

    clock.now += 1
    await run.tick()
    await run.tick()
    assert.strictEqual(
      (await getBookRequest(request.uuid))?.ebookStatus,
      "stalled",
    )
    assert.deepStrictEqual(sent, ["ebook-stalled"])

    // a seeder comes back: it picks up again, and the torrent was never re-added
    const torrent = adapter.torrents.get(hash)!
    adapter.torrents.set(hash, { ...torrent, bytesDone: 10, progress: 0.1 })
    await run.tick()
    const stored = await getBookRequest(request.uuid)
    assert.strictEqual(stored?.ebookStatus, "downloading")
    assert.strictEqual(stored.ebookProgress, 0.1)
    assert.deepStrictEqual(adapter.added, [hash])
    const events = await getBookRequestEvents(request.uuid)
    assert.deepStrictEqual(
      events.map((event) => event.kind),
      ["requested", "ebook-added", "ebook-stalled", "ebook-resumed"],
    )
  })

  it("retries a stalled replacement on schedule after both a transient failure and an exhausted budget", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    const shelf = giveShelf(ctx, reader)
    await setRequestCollection(reader, shelf)
    await setAutoReplaceStalled(reader, true)
    const first = { ...release("e1", "ebook"), title: "Book" }
    const alternative = { ...release("e2", "ebook"), title: "Book" }
    const adapter = new MemoryAdapter([first, alternative])
    const request = await requestEbook(reader, adapter)
    const clock = { now: Date.now() }
    const before = clock.now - 24 * 60 * 60_000 + 3 * STALL_MS - 1
    await seedSpentDownloads(
      reader,
      shelf,
      before,
      Array.from({ length: HOUSEHOLD_DAILY_DOWNLOADS - 1 }, (_, i) =>
        i.toString(16).padStart(40, "f"),
      ),
    )
    const search = vi
      .spyOn(adapter, "search")
      .mockRejectedValueOnce(new AdapterError("Temporarily unavailable", 503))
    const { engine: run, sent } = engine(adapter, clock)
    await run.tick()
    clock.now += STALL_MS
    await run.tick()
    expect(await getBookRequest(request.uuid)).toMatchObject({
      ebookStatus: "stalled",
      ebookRelease: { id: first.id },
    })
    await run.tick()
    expect(search).toHaveBeenCalledTimes(1)
    clock.now += STALL_MS
    await run.tick()
    expect(await getBookRequest(request.uuid)).toMatchObject({
      ebookStatus: "stalled",
      ebookRelease: { id: first.id },
    })
    await run.tick()
    expect(search).toHaveBeenCalledTimes(2)
    const restarted = engine(adapter, clock)
    clock.now += STALL_MS
    await restarted.engine.tick()
    expect(await getBookRequest(request.uuid)).toMatchObject({
      ebookStatus: "downloading",
      ebookRelease: { id: alternative.id },
    })
    expect(search).toHaveBeenCalledTimes(3)
    expect(restarted.switched).toEqual(["ebook"])
    expect(sent).toEqual([])
  })

  it("switches stalled narration to comparable editions at most twice and keeps the old torrents", async () => {
    using ctx = setupTestDb()
    const reader = seedReader(ctx, "reader")
    const shelf = privateShelf(ctx, reader)
    await setRequestCollection(reader, shelf)
    await setAutoReplaceStalled(reader, true)
    const own = seedLibraryBook(ctx, {
      shelf,
      title: "First Watch",
      author: seriesAuthor,
      series: { name: seriesName, position: 1 },
    })
    const narrator = await ctx.db
      .insertInto("creator")
      .values({
        name: "Pat Reader",
        fileAs: "Pat Reader",
      })
      .returning("uuid")
      .executeTakeFirstOrThrow()
    await ctx.db
      .insertInto("bookToCreator")
      .values({ bookUuid: own, creatorUuid: narrator.uuid, role: "nrt" })
      .execute()
    const [series] = await getSeries(reader)
    assert.ok(series)
    const versions = [
      ["a1", "Pat Reader", false, 20],
      ["a2", "Pat Reader", false, 10],
      ["a3", "Pat Reader", false, 9],
      ["a4", "Pat Reader", false, 8],
      ["b1", "Other Narrator", false, 35],
      ["b2", "Pat Reader", true, 40],
    ] as const
    const adapter = new MemoryAdapter(
      versions.map(([id, voice, abridged, seeders]) => {
        const candidate = catalogRelease(id, "audio", "Middle Watch", seeders)
        candidate.facts.narrators = { value: [voice], source: "field" }
        candidate.facts.abridged = { value: abridged, source: "field" }
        return candidate
      }),
    )
    const clock = { now: Date.now() }
    const request = await createRequest(
      reader,
      {
        kind: "gap",
        input: { seriesUuid: series.uuid, position: 2 },
        work: catalogBook(2, "Middle Watch").work,
        audio: { source: "src", id: "a1", kind: "audio" },
      },
      adapter,
      clock.now,
    )
    const { engine: run, sent, switched } = engine(adapter, clock)
    await run.tick()
    for (const id of ["a2", "a3"]) {
      clock.now += STALL_MS
      await run.tick()
      expect(await getBookRequest(request.uuid)).toMatchObject({
        audioStatus: "downloading",
        audioRelease: { id },
      })
      await run.tick()
    }
    expect(switched).toEqual(["audio", "audio"])
    expect(sent).toEqual([])
    // Restarting the engine cannot reset the limit or the household charges.
    const restarted = engine(adapter, clock)
    clock.now += STALL_MS
    await restarted.engine.tick()
    expect(await getBookRequest(request.uuid)).toMatchObject({
      audioStatus: "stalled",
      audioRelease: { id: "a3" },
    })
    expect(restarted.sent).toEqual(["audio-stalled"])
    expect(restarted.switched).toEqual([])
    expect(adapter.added).toEqual(
      ["a1", "a2", "a3"].map((id) => release(id, "audio").infohash),
    )
    expect(await countRequestDownloads(clock.now - 24 * 60 * 60_000)).toBe(3)
    const events = await getBookRequestEvents(request.uuid)
    expect(
      events
        .filter(({ kind }) => kind === "audio-auto-switched")
        .map(({ message }) => message),
    ).toEqual([
      "Switched to another version: no one was sharing the first",
      "Switched to another version: no one was sharing the first",
    ])
  })

  it("fails a download whose files are outside the seed folder", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    await setRequestCollection(reader, giveShelf(ctx, reader))
    const adapter = new MemoryAdapter([release("e1", "ebook")])
    const request = await requestEbook(reader, adapter)
    const hash = request.ebookInfohash!
    adapter.torrents.set(hash, {
      infohash: hash,
      progress: 1,
      bytesDone: 100,
      seedersConnected: 1,
      state: "seeding",
      folder: "../elsewhere",
      files: [{ path: "book.epub", size: 100 }],
    })
    const { engine: run, sent } = engine(adapter, { now: 0 })
    await run.tick()

    const stored = await getBookRequest(request.uuid)
    assert.strictEqual(stored?.ebookStatus, "failed")
    assert.match(stored.ebookError ?? "", /outside the seed folder/)
    assert.deepStrictEqual(sent, ["ebook-failed"])
  })
})

describe("one book from a collection", () => {
  const omnibus = (): Release => ({
    ...release("omnibus", "ebook"),
    title: "The Young Hornblower Omnibus",
    authors: ["C S Forester"],
    files: [
      {
        path: "Omnibus/mr_midshipman_hornblower_hornblower_saga_.epub",
        size: 800,
      },
      { path: "Omnibus/hornblower_and_the_hotspur.epub", size: 300 },
      { path: "Omnibus/lieutenant_hornblower.epub", size: 300 },
    ],
    facts: {
      ...release("omnibus", "ebook").facts,
      pack: { value: true, source: "field" },
    },
  })
  const ask = (userId: UUID, adapter: AcquisitionAdapter, title: string) =>
    createRequest(
      userId,
      {
        kind: "title",
        input: { text: title },
        work: { title, authors: ["C. S. Forester"] },
        ebook: { source: "src", id: "omnibus", kind: "ebook" },
      },
      adapter,
    )

  it("downloads only the requested book, and adds a second reader's book to the same download", async () => {
    using ctx = setupTestDb()
    const [first, second] = household(ctx)
    await setRequestCollection(first, giveShelf(ctx, first))
    await setRequestCollection(second, giveShelf(ctx, second))
    const adapter = new MemoryAdapter([omnibus()])
    const { engine: run } = engine(adapter, { now: 0 })

    const lieutenant = await ask(first, adapter, "Lieutenant Hornblower")
    assert.deepStrictEqual(
      lieutenant.ebookRelease?.selection?.map((file) => file.path),
      ["Omnibus/lieutenant_hornblower.epub"],
    )
    await run.tick()
    assert.deepStrictEqual(adapter.addedFiles, [
      ["Omnibus/lieutenant_hornblower.epub"],
    ])

    const midshipman = await ask(second, adapter, "Mr. Midshipman Hornblower")
    await run.tick()
    assert.deepStrictEqual(adapter.addedFiles.at(-1), [
      "Omnibus/lieutenant_hornblower.epub",
      "Omnibus/mr_midshipman_hornblower_hornblower_saga_.epub",
    ])

    // the first book is in; the second is not, and waits for its own file
    const hash = lieutenant.ebookInfohash!
    const torrent = adapter.torrents.get(hash)!
    adapter.torrents.set(hash, {
      ...torrent,
      files: torrent.files.map((file) => ({
        ...file,
        progress: file.path.includes("lieutenant") ? 1 : 0,
      })),
    })
    await run.tick()
    const events = async (uuid: UUID) =>
      (await getBookRequestEvents(uuid)).map((event) => event.kind)
    assert.ok((await events(lieutenant.uuid)).includes("ebook-downloaded"))
    assert.ok(!(await events(midshipman.uuid)).includes("ebook-downloaded"))
  })

  it("fails a format the adapter refuses, instead of asking again every check", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    await setRequestCollection(reader, giveShelf(ctx, reader))
    const adapter = new MemoryAdapter([release("e1", "ebook")])
    const request = await requestEbook(reader, adapter)
    adapter.add = () =>
      Promise.reject(
        new AdapterError("Release does not contain the requested format", 422),
      )
    const { engine: run, sent } = engine(adapter, { now: 0 })
    await run.tick()
    const stored = await getBookRequest(request.uuid)
    assert.ok(stored)
    assert.strictEqual(stored.ebookStatus, "failed")
    assert.strictEqual(
      stored.ebookError,
      "Ebook: Release does not contain the requested format",
    )
    assert.deepStrictEqual(sent, ["ebook-failed"])
  })

  it("fails a download the client stopped with an error, without waiting for a stall", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    await setRequestCollection(reader, giveShelf(ctx, reader))
    const adapter = new MemoryAdapter([release("e1", "ebook")])
    const request = await requestEbook(reader, adapter)
    const clock = { now: 0 }
    const { engine: run, sent } = engine(adapter, clock)
    await run.tick()
    const hash = (await getBookRequest(request.uuid))!.ebookInfohash!
    adapter.torrents.set(hash, {
      ...adapter.torrents.get(hash)!,
      state: "error",
    })
    clock.now = 60_000
    await run.tick()
    const stored = await getBookRequest(request.uuid)
    assert.strictEqual(stored?.ebookStatus, "failed")
    assert.strictEqual(
      stored.ebookError,
      "Ebook: the download stopped with an error",
    )
    assert.deepStrictEqual(sent, ["ebook-failed"])
  })

  it("asks for every file again when another request trimmed a whole download", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    await setRequestCollection(reader, giveShelf(ctx, reader))
    const whole = {
      ...release("e1", "ebook"),
      files: [
        { path: "Book/book.epub", size: 10 },
        { path: "Book/cover.jpg", size: 10 },
      ],
    }
    const adapter = new MemoryAdapter([whole])
    const request = await requestEbook(reader, adapter)
    const { engine: run } = engine(adapter, { now: 0 })
    await run.tick()
    const hash = request.ebookInfohash!
    const torrent = adapter.torrents.get(hash)!
    adapter.torrents.set(hash, {
      ...torrent,
      files: torrent.files.map((file, index) => ({
        ...file,
        wanted: index === 0,
      })),
    })
    await run.tick()
    assert.deepStrictEqual(adapter.addedFiles, [null, "all"])
  })

  it("refuses a collection that keeps every book in one file", async () => {
    using ctx = setupTestDb()
    const [reader] = household(ctx)
    await setRequestCollection(reader, giveShelf(ctx, reader))
    const adapter = new MemoryAdapter([
      {
        ...omnibus(),
        files: [
          { path: "Omnibus/The Young Hornblower Omnibus.epub", size: 700 },
        ],
      },
    ])
    await assert.rejects(
      ask(reader, adapter, "Lieutenant Hornblower"),
      (error) =>
        error instanceof RequestError &&
        error.message.includes("All the books are in one file"),
    )
  })
})

describe("deliverySource", () => {
  const torrent = (folder: string | null, paths: string[]): TorrentStatus => ({
    infohash: "0".repeat(40),
    progress: 1,
    bytesDone: 1,
    seedersConnected: 1,
    state: "seeding",
    folder,
    files: paths.map((path) => ({ path, size: 1 })),
  })

  it("takes the folder holding every disc of an audiobook", () => {
    assert.strictEqual(
      deliverySource(
        SEED,
        "audio",
        torrent("src/h", [
          "Book/CD1/01.mp3",
          "Book/CD2/01.mp3",
          "Book/cover.jpg",
        ]),
      ).path,
      join(SEED, "src", "h", "Book"),
    )
  })

  it("takes the largest EPUB", () => {
    const status = torrent("src/h", [])
    status.files = [
      { path: "small.epub", size: 1 },
      { path: "Book/book.epub", size: 9 },
    ]
    assert.strictEqual(
      deliverySource(SEED, "ebook", status).path,
      join(SEED, "src", "h", "Book", "book.epub"),
    )
  })

  it("refuses paths that leave the seed folder", () => {
    for (const status of [
      torrent("../../etc", ["passwd.epub"]),
      torrent("src/h", ["../../../outside.epub"]),
      torrent(null, ["book.epub"]),
    ]) {
      assert.throws(
        () => deliverySource(SEED, "ebook", status),
        (error) => error instanceof DeliveryError && !error.retryable,
      )
    }
  })

  it("takes only the chosen files out of a collection", () => {
    const status = torrent("src/h", [])
    status.files = [
      { path: "Pack/Book One.epub", size: 1 },
      { path: "Pack/Book Two.epub", size: 9 },
      { path: "Pack/One/01.mp3", size: 5 },
      { path: "Pack/Two/01.mp3", size: 5 },
    ]
    assert.deepStrictEqual(
      deliverySource(SEED, "ebook", status, [
        { path: "Pack/Book One.epub", size: 1 },
      ]),
      { path: join(SEED, "src", "h", "Pack", "Book One.epub"), apart: null },
    )
    assert.deepStrictEqual(
      deliverySource(SEED, "audio", status, [
        { path: "Pack/Two/01.mp3", size: 5 },
      ]),
      { path: join(SEED, "src", "h", "Pack", "Two"), apart: null },
    )
  })

  it("sets a book's tracks apart when other books share its folder", () => {
    const status = torrent("src/h", ["Pack/One.m4b", "Pack/Two.m4b"])
    assert.deepStrictEqual(
      deliverySource(SEED, "audio", status, [
        { path: "Pack/One.m4b", size: 1 },
      ]),
      {
        path: join(SEED, "src", "h", "Pack"),
        apart: [join(SEED, "src", "h", "Pack", "One.m4b")],
      },
    )
  })
})

describe("selectionProgress", () => {
  const status = (files: TorrentStatus["files"]): TorrentStatus => ({
    infohash: "0".repeat(40),
    progress: 0.5,
    bytesDone: 50,
    seedersConnected: 1,
    state: "downloading",
    folder: "src/h",
    files,
  })

  it("counts only the request's own files", () => {
    const torrent = status([
      { path: "a.epub", size: 100, progress: 1, wanted: true },
      { path: "b.epub", size: 300, progress: 0.5, wanted: true },
    ])
    assert.deepStrictEqual(
      selectionProgress(torrent, [{ path: "a.epub", size: 100 }]),
      {
        progress: 1,
        bytesDone: 100,
        unwanted: false,
        missing: false,
      },
    )
    const second = selectionProgress(torrent, [{ path: "b.epub", size: 300 }])
    assert.strictEqual(second.bytesDone, 150)
    assert.ok(second.progress < 1)
    assert.strictEqual(
      selectionProgress(torrent, [{ path: "c.epub", size: 1 }]).missing,
      true,
    )
  })

  it("treats a whole download another request trimmed as unfinished", () => {
    const torrent = status([
      { path: "a.epub", size: 100, progress: 1, wanted: true },
      { path: "b.epub", size: 300, progress: 0, wanted: false },
    ])
    const whole = selectionProgress({ ...torrent, progress: 1 }, null)
    assert.strictEqual(whole.unwanted, true)
    assert.ok(whole.progress < 1)
  })
})
