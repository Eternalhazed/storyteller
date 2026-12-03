import assert from "node:assert"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, it, vi } from "vitest"

import { setupTestDb } from "@/__tests__/harness/testDb"
import type * as Deliver from "@/assets/library/deliver"
import { getBookRequest } from "@/database/bookRequests"
import { type AcquisitionAdapter } from "@/requests/adapter"
import { RequestEngine } from "@/requests/engine"
import { createRequest, setRequestCollection } from "@/requests/service"
import { type Release, type TorrentStatus } from "@/requests/types"
import { type UUID } from "@/uuid"

const imported = vi.hoisted(() => ({ sources: [] as string[][] }))

vi.mock("@/assets/library/deliver", async (importOriginal) => {
  const actual = await importOriginal<typeof Deliver>()
  return {
    ...actual,
    deliverFormat: async (input: { source: string; bookUuid: UUID }) => {
      imported.sources.push(await readdir(input.source, { recursive: true }))
      return { bookUuid: input.bookUuid, outcome: "created" }
    },
  }
})

vi.mock("@/work/seriesLookup", () => ({
  lookUpSeriesForNewBook: () => Promise.resolve(),
}))

const HASH = "f".repeat(40)
const BOOK = "Pack/01 Fire In The East.m4b"
const TRACKS = [BOOK, "Pack/02 King Of Kings.m4b"]

const pack: Release = {
  source: "src",
  id: "pack",
  kind: "audio",
  title: "Warrior Of Rome Books 1-6",
  authors: ["Harry Sidebottom"],
  seeders: 5,
  size: 20,
  infohash: HASH,
  files: TRACKS.map((path) => ({ path, size: 10 })),
  facts: {
    narrators: null,
    abridged: null,
    dramatized: null,
    language: null,
    fileTypes: null,
    bitrateKbps: null,
    durationSeconds: null,
    pack: { value: true, source: "field" },
    series: null,
    publishedYear: null,
  },
}

const torrent: TorrentStatus = {
  infohash: HASH,
  progress: 1,
  bytesDone: 10,
  seedersConnected: 1,
  state: "seeding",
  folder: `src/${HASH}`,
  files: TRACKS.map((path, index) => ({
    path,
    size: 10,
    progress: index === 0 ? 1 : 0,
    wanted: index === 0,
  })),
}

const adapter: AcquisitionAdapter = {
  search: () => Promise.resolve([pack]),
  inspect: () => Promise.resolve(pack),
  add: () => Promise.resolve({ infohash: HASH, alreadyPresent: true }),
  status: () => Promise.resolve([torrent]),
}

const folders: string[] = []
afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true })
  }
})

describe("a book that shares its folder with other books", () => {
  it("is copied apart, imported alone, and the copy removed", async () => {
    using ctx = setupTestDb()
    const seedDir = await mkdtemp(join(tmpdir(), "seed-"))
    const stagingDir = await mkdtemp(join(tmpdir(), "staging-"))
    folders.push(seedDir, stagingDir)
    // only the requested book was downloaded; the other is not on disk
    await mkdir(join(seedDir, "src", HASH, "Pack"), { recursive: true })
    await writeFile(join(seedDir, "src", HASH, BOOK), "audio")

    const reader = randomUUID()
    const permission = randomUUID()
    ctx.sqlite
      .prepare(`INSERT INTO user_permission (uuid, book_read) VALUES (?, 1)`)
      .run(permission)
    ctx.sqlite
      .prepare(
        `INSERT INTO "user" (id, user_permission_uuid, email) VALUES (?, ?, ?)`,
      )
      .run(reader, permission, "reader@example.com")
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

    const request = await createRequest(
      reader,
      {
        kind: "title",
        input: { text: "Fire in the East" },
        work: { title: "Fire in the East", authors: ["Harry Sidebottom"] },
        audio: { source: "src", id: "pack", kind: "audio" },
      },
      adapter,
    )
    await new RequestEngine({
      adapter,
      seedDir,
      stagingDir,
      notify: () => Promise.resolve(),
    }).tick()

    assert.deepStrictEqual(imported.sources, [["01 Fire In The East.m4b"]])
    assert.strictEqual(
      (await getBookRequest(request.uuid))?.audioStatus,
      "ready",
    )
    assert.deepStrictEqual(await readdir(stagingDir), [])
    assert.deepStrictEqual(await readdir(join(seedDir, "src", HASH, "Pack")), [
      "01 Fire In The East.m4b",
    ])
  })

  it("clears a copy left behind by a request no longer open", async () => {
    using _ctx = setupTestDb()
    const stagingDir = await mkdtemp(join(tmpdir(), "staging-"))
    folders.push(stagingDir)
    await mkdir(join(stagingDir, HASH, "left"), { recursive: true })
    await writeFile(join(stagingDir, HASH, "left", "track.m4b"), "audio")
    await new RequestEngine({
      adapter,
      seedDir: stagingDir,
      stagingDir,
      notify: () => Promise.resolve(),
    }).tick()
    assert.deepStrictEqual(await readdir(stagingDir), [])
  })
})
