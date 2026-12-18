import assert from "node:assert/strict"
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import Piscina from "piscina"
import { afterAll, afterEach, it, vi } from "vitest"

import { seedBooks, setupTestDb } from "@/__tests__/harness/testDb"
import { BOOK_MAPS_DIR, removeBookMaps } from "@/assets/bookMaps"
import { DECIDER_MODELS } from "@/decider/client"
import { BOOK_MAP_ENHANCER } from "@/schemas/v2/bookMaps"
import { encryptSecret } from "@/secrets"
import type { UUID } from "@/uuid"
import type { BookMapTask, BookMapUpgrade } from "@/work/bookMaps/generate"
import { backfillBookMaps, enqueueBookMaps } from "@/work/bookMaps/queue"

vi.mock(import("@/directories"), async (original) => ({
  ...(await original()),
  DATA_DIR: await mkdtemp(join(tmpdir(), "book-map-queue-")),
}))

afterEach(async () => {
  vi.restoreAllMocks()
  globalThis.bookMapEnhancerRetryAt = undefined
  assert.ok(BOOK_MAPS_DIR.startsWith(join(tmpdir(), "book-map-queue-")))
  await rm(BOOK_MAPS_DIR, { recursive: true, force: true })
})
afterAll(async () => {
  await globalThis.bookMapPool?.destroy()
  globalThis.bookMapPool = undefined
  assert.ok(BOOK_MAPS_DIR.startsWith(join(tmpdir(), "book-map-queue-")))
  await rm(join(BOOK_MAPS_DIR, ".."), { recursive: true, force: true })
})

it("sweeps missing results, upgrades text-only manifests when configured, and accepts either endpoint", async () => {
  using ctx = setupTestDb()
  const [first, second] = seedBooks(ctx, [
    { title: "First", ebook: "first.epub", readaloud: "other.epub" },
    { title: "Second", ebook: "missing.epub", readaloud: "second.epub" },
  ])
  ctx.sqlite.exec("UPDATE ebook SET missing=1 WHERE filepath='missing.epub'")
  const marker = join(BOOK_MAPS_DIR, "backfill-version")
  const attempts: string[] = []
  const pool = vi
    .spyOn(Piscina.prototype, "run")
    .mockImplementation(async (task: BookMapTask) => {
      attempts.push(task.epubPath)
      if (task.epubPath === "second.epub" && attempts.length <= 2)
        throw new Error("Decider unavailable")
      const decider = task.key
        ? task.epubPath === "first.epub"
          ? DECIDER_MODELS[0]
          : DECIDER_MODELS[1]
        : null
      await writeFile(
        join(task.directory, "maps.json"),
        JSON.stringify({
          schemaVersion: 1,
          generator: { version: 1, decider },
          maps: [],
        }),
      )
    })
  await backfillBookMaps()
  assert.deepEqual(attempts.sort(), ["first.epub", "second.epub"])
  await assert.rejects(readFile(marker), { code: "ENOENT" })
  assert.deepEqual(await readdir(BOOK_MAPS_DIR), [first])
  await backfillBookMaps(true)
  assert.equal(attempts[2], "second.epub")
  assert.equal((await readFile(marker, "utf8")).trim(), "1")
  ctx.sqlite
    .prepare("UPDATE settings SET value = ? WHERE name = 'openRouterApiKey'")
    .run(JSON.stringify(await encryptSecret("synthetic")))
  await backfillBookMaps(true)
  assert.equal(pool.mock.calls.length, 5)
  assert.ok(
    (
      await readFile(join(BOOK_MAPS_DIR, second!, "maps.json"), "utf8")
    ).includes(DECIDER_MODELS[1]),
  )
  await backfillBookMaps(true)
  assert.equal(pool.mock.calls.length, 5)
})

it("redraws a published book's maps from a copy and waits after the image model refuses", async () => {
  using ctx = setupTestDb()
  const id = seedBooks(ctx, [{ title: "Atlas", ebook: "atlas.epub" }])[0]!
  ctx.sqlite
    .prepare("UPDATE settings SET value = ? WHERE name = 'openRouterApiKey'")
    .run(JSON.stringify(await encryptSecret("synthetic")))
  const published = join(BOOK_MAPS_DIR, id)
  await mkdir(published, { recursive: true })
  const manifest = {
    schemaVersion: 1,
    generator: { version: 1, decider: DECIDER_MODELS[0] },
    maps: [
      {
        id: "1",
        title: "Map",
        width: 300,
        height: 160,
        original: "1-original.jpg",
        enhanced: "1-enhanced.jpg",
        enhancer: "local",
      },
    ],
  }
  await writeFile(join(published, "maps.json"), JSON.stringify(manifest))
  await writeFile(join(published, "1-original.jpg"), "original")
  let refuse = true
  const pool = vi
    .spyOn(Piscina.prototype, "run")
    .mockImplementation(async (task: BookMapUpgrade, options) => {
      assert.equal(options?.name, "upgradeBookMaps")
      assert.equal(
        await readFile(join(task.directory, "1-original.jpg"), "utf8"),
        "original",
      )
      if (refuse) return { changed: false, blocked: true }
      manifest.maps[0]!.enhancer = BOOK_MAP_ENHANCER
      await writeFile(
        join(task.directory, "maps.json"),
        JSON.stringify(manifest),
      )
      return { changed: true, blocked: false }
    })
  await backfillBookMaps(true)
  await backfillBookMaps(true)
  assert.equal(pool.mock.calls.length, 1)
  refuse = false
  const later = Date.now() + 60 * 60_000
  vi.spyOn(Date, "now").mockReturnValue(later)
  await backfillBookMaps(true)
  assert.equal(pool.mock.calls.length, 2)
  assert.ok(
    (await readFile(join(published, "maps.json"), "utf8")).includes(
      BOOK_MAP_ENHANCER,
    ),
  )
  assert.equal(
    await readFile(join(published, "1-original.jpg"), "utf8"),
    "original",
  )
  await backfillBookMaps(true)
  assert.equal(pool.mock.calls.length, 2)
})

it("removes work folders a crashed run left behind, but not a live one", async () => {
  using _ctx = setupTestDb()
  const crashed = join(BOOK_MAPS_DIR, "book.tmp-crashed")
  const live = join(BOOK_MAPS_DIR, "book.tmp-live")
  await mkdir(crashed, { recursive: true })
  await mkdir(live)
  const old = new Date(Date.now() - 2 * 60 * 60_000)
  await utimes(crashed, old, old)
  await backfillBookMaps(true)
  assert.deepEqual(
    (await readdir(BOOK_MAPS_DIR)).filter((entry) => entry.includes(".tmp-")),
    ["book.tmp-live"],
  )
})

it("does not publish an in-flight generation after deletion or replacement", async () => {
  using ctx = setupTestDb()
  const id = seedBooks(ctx, [
    { title: "Changing", ebook: "source.epub" },
  ])[0]! as UUID
  const started = Promise.withResolvers<undefined>()
  const proceed = Promise.withResolvers<undefined>()
  const pool = vi
    .spyOn(Piscina.prototype, "run")
    .mockImplementation(async (task: BookMapTask) => {
      await writeFile(join(task.directory, "maps.json"), "old")
      started.resolve(undefined)
      await proceed.promise
    })
  const finished = enqueueBookMaps(id)
  await started.promise
  const duplicate = enqueueBookMaps(id)
  await removeBookMaps(id)
  proceed.resolve(undefined)
  await Promise.all([finished, duplicate])
  assert.equal(pool.mock.calls.length, 1)
  assert.deepEqual(await readdir(BOOK_MAPS_DIR), [])
})
