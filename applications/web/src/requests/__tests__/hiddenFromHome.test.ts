import assert from "node:assert"
import { randomUUID } from "node:crypto"

import { describe, it, vi } from "vitest"

import { setupTestDb } from "@/__tests__/harness/testDb"
import type * as Deliver from "@/assets/library/deliver"
import {
  getBookRequest,
  getBookRequestsForUser,
  setRequestsHiddenFromHome,
} from "@/database/bookRequests"
import { type AcquisitionAdapter } from "@/requests/adapter"
import { RequestEngine } from "@/requests/engine"
import { toRequestView } from "@/requests/http"
import { createRequest, setRequestCollection } from "@/requests/service"
import {
  type Milestone,
  type Release,
  type TorrentStatus,
} from "@/requests/types"
import { type UUID } from "@/uuid"

// The import itself is covered elsewhere; this is about what hiding stops.
vi.mock("@/assets/library/deliver", async (importOriginal) => ({
  ...(await importOriginal<typeof Deliver>()),
  deliverFormat: (input: { bookUuid: UUID }) =>
    Promise.resolve({ bookUuid: input.bookUuid, outcome: "created" }),
}))

vi.mock("@/work/seriesLookup", () => ({
  lookUpSeriesForNewBook: () => Promise.resolve(),
}))

const HASH = "d".repeat(40)
const FILES = [{ path: "Book/Book.epub", size: 10 }]

const release: Release = {
  source: "src",
  id: "e1",
  kind: "ebook",
  title: "Book",
  authors: [],
  seeders: 5,
  size: 10,
  infohash: HASH,
  files: FILES,
  facts: {
    narrators: null,
    abridged: null,
    dramatized: null,
    language: null,
    fileTypes: { value: ["epub"], source: "files" },
    bitrateKbps: null,
    durationSeconds: null,
    pack: null,
    series: null,
    publishedYear: null,
  },
}

describe("a request hidden from Home", () => {
  it("keeps advancing to ready and still sends its notification", async () => {
    using ctx = setupTestDb()
    const [reader, housemate] = [randomUUID(), randomUUID()]
    for (const userId of [reader, housemate]) {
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
    const shelf = randomUUID()
    ctx.sqlite
      .prepare(`INSERT INTO collection (uuid, name, public) VALUES (?, ?, 0)`)
      .run(shelf, "Shelf")
    ctx.sqlite
      .prepare(
        `INSERT INTO collection_to_user (user_id, collection_uuid) VALUES (?, ?)`,
      )
      .run(reader, shelf)
    await setRequestCollection(reader, shelf)

    let torrent: TorrentStatus | null = null
    const adapter: AcquisitionAdapter = {
      search: () => Promise.resolve([release]),
      inspect: () => Promise.resolve(release),
      add: () => {
        torrent = {
          infohash: HASH,
          progress: 0.4,
          bytesDone: 4,
          seedersConnected: 2,
          state: "downloading",
          folder: `src/${HASH}`,
          files: FILES.map((file) => ({ ...file, progress: 0.4 })),
        }
        return Promise.resolve({ infohash: HASH, alreadyPresent: false })
      },
      status: () => Promise.resolve(torrent ? [torrent] : []),
    }
    const sent: Milestone[] = []
    const engine = new RequestEngine({
      adapter,
      seedDir: "/seed",
      notify: (_request, milestone) => {
        sent.push(milestone)
        return Promise.resolve()
      },
    })

    const request = await createRequest(
      reader,
      {
        kind: "title",
        input: { text: "Book" },
        work: { title: "Book", authors: [] },
        ebook: { source: "src", id: "e1", kind: "ebook" },
      },
      adapter,
    )
    await engine.tick()
    assert.strictEqual(
      (await getBookRequest(request.uuid))?.ebookStatus,
      "downloading",
    )

    // someone else's hide changes nothing
    await setRequestsHiddenFromHome(housemate, [request.uuid], true)
    assert.strictEqual(
      (await getBookRequest(request.uuid))?.hiddenFromHomeAt,
      null,
    )

    await setRequestsHiddenFromHome(reader, [request.uuid], true)
    const hidden = await getBookRequest(request.uuid)
    assert.ok(hidden?.hiddenFromHomeAt)
    assert.strictEqual(hidden.closedAt, null)

    torrent = {
      ...torrent!,
      progress: 1,
      bytesDone: 10,
      state: "seeding",
      files: FILES.map((file) => ({ ...file, progress: 1 })),
    }
    for (let pass = 0; pass < 3; pass++) await engine.tick()

    const done = await getBookRequest(request.uuid)
    assert.strictEqual(done?.ebookStatus, "ready")
    assert.deepStrictEqual(sent, ["readable"])
    // still listed for Book activity, still hidden from Home
    const [open] = await getBookRequestsForUser(reader, { open: true })
    assert.strictEqual(open?.uuid, request.uuid)
    assert.strictEqual((await toRequestView(open)).hiddenFromHome, true)

    await setRequestsHiddenFromHome(reader, [request.uuid], false)
    const shown = await getBookRequest(request.uuid)
    assert.ok(shown)
    assert.strictEqual((await toRequestView(shown)).hiddenFromHome, false)
  })
})
