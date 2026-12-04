import assert from "node:assert"
import { randomUUID } from "node:crypto"
import { join, resolve } from "node:path"

import { describe, it, vi } from "vitest"

import {
  seedBooks,
  type TestDbContext,
  setupTestDb,
} from "@/__tests__/harness/testDb"
import { DeliveryError } from "@/assets/library/deliver"
import {
  type BookRequest,
  getBookRequest,
  getBookRequestEvents,
  updateBookRequest,
} from "@/database/bookRequests"
import { updateBook } from "@/database/books"
import { createJob, updateJob } from "@/database/jobs"
import { type AcquisitionAdapter, AdapterError } from "@/requests/adapter"
import {
  RequestEngine,
  STALL_MS,
  deliverySource,
  selectionProgress,
} from "@/requests/engine"
import {
  HOUSEHOLD_DAILY_DOWNLOADS,
  RequestError,
  createRequest,
  getOwnRequest,
  setRequestCollection,
} from "@/requests/service"
import {
  type Milestone,
  type Release,
  type TorrentStatus,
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
  return {
    sent,
    engine: new RequestEngine({
      adapter,
      seedDir: SEED,
      notify: (_request: BookRequest, milestone: Milestone) => {
        sent.push(milestone)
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
    const adapter = new MemoryAdapter([release("e1", "ebook")])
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
