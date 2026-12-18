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
import { afterAll, afterEach, expect, it, vi } from "vitest"

import { seedBooks, setupTestDb } from "@/__tests__/harness/testDb"
import { BOOK_MAPS_DIR, removeBookMaps } from "@/assets/bookMaps"
import { DECIDER_MODELS } from "@/decider/client"
import { logger } from "@/logging"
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

it("never pays to regenerate published editions and only restores on explicit request, even without a key", async () => {
  using ctx = setupTestDb()
  const id = seedBooks(ctx, [{ title: "Atlas", ebook: "atlas.epub" }])[0]!
  const published = join(BOOK_MAPS_DIR, id)
  await mkdir(published, { recursive: true })
  const path = join(published, "maps.json")
  const manifest = {
    schemaVersion: 1,
    generator: { version: 1, decider: null },
    maps: ["local", BOOK_MAP_ENHANCER, "custom", undefined].map(
      (enhancer, index) => ({
        id: String(index + 1),
        title: "Map",
        width: 300,
        height: 160,
        original: `${index + 1}-original.jpg`,
        enhanced: `${index + 1}-enhanced.jpg`,
        enhancer,
      }),
    ),
  }
  const saved = JSON.stringify(manifest)
  await writeFile(path, saved)
  const pool = vi
    .spyOn(Piscina.prototype, "run")
    .mockImplementation(async (task: BookMapUpgrade) => {
      await writeFile(join(task.directory, "maps.json"), saved)
    })
  await backfillBookMaps(true)
  ctx.sqlite
    .prepare("UPDATE settings SET value = ? WHERE name = 'openRouterApiKey'")
    .run(JSON.stringify(await encryptSecret("synthetic")))
  await backfillBookMaps(true)
  assert.equal(pool.mock.calls.length, 0)
  assert.equal(await readFile(path, "utf8"), saved)

  ctx.sqlite.exec("DELETE FROM settings WHERE name = 'openRouterApiKey'")
  await writeFile(
    path,
    JSON.stringify({
      ...manifest,
      maps: [{ ...manifest.maps[0], restoreOriginalInk: true }],
    }),
  )
  await backfillBookMaps(true)
  await backfillBookMaps(true)
  assert.equal(pool.mock.calls.length, 1)
  const [call] = pool.mock.calls
  assert.ok(call)
  assert.equal(call[1]?.name, "upgradeBookMaps")
  expect(call[0]).not.toHaveProperty("key")
  assert.equal(await readFile(path, "utf8"), saved)
})

const customMap = {
  id: "1",
  title: "Map",
  width: 300,
  height: 160,
  original: "1-original.jpg",
  enhanced: "1-enhanced.jpg",
  enhancer: "custom",
}
const textOnly = {
  schemaVersion: 1,
  generator: { version: 1, decider: null },
  maps: [],
}

it.each(["1-enhanced.jpg", "2-enhanced.jpg", "notes.txt"])(
  "keeps a manual change to %s during ink restoration",
  async (file) => {
    using ctx = setupTestDb()
    const id = seedBooks(ctx, [{ title: "Atlas", ebook: "atlas.epub" }])[0]!
    const published = join(BOOK_MAPS_DIR, id)
    await mkdir(published, { recursive: true })
    const request = JSON.stringify({
      ...textOnly,
      maps: [
        { ...customMap, restoreOriginalInk: true },
        {
          ...customMap,
          id: "2",
          original: "2-original.jpg",
          enhanced: "2-enhanced.jpg",
        },
      ],
    })
    await writeFile(join(published, "maps.json"), request)
    await writeFile(join(published, "1-enhanced.jpg"), "before")
    await writeFile(join(published, "2-enhanced.jpg"), "before")
    vi.spyOn(Piscina.prototype, "run").mockImplementation(
      async ({ directory }: BookMapUpgrade) => {
        await writeFile(join(directory, "1-enhanced.jpg"), "restored")
        await writeFile(join(directory, "maps.json"), JSON.stringify(textOnly))
        await writeFile(join(published, file), "manual")
      },
    )
    await backfillBookMaps(true)
    assert.equal(await readFile(join(published, file), "utf8"), "manual")
    assert.equal(await readFile(join(published, "maps.json"), "utf8"), request)
    await assert.rejects(readFile(join(BOOK_MAPS_DIR, "backfill-version")), {
      code: "ENOENT",
    })
  },
)

it("recovers an interrupted swap before cleanup or paid discovery", async () => {
  using ctx = setupTestDb()
  const id = seedBooks(ctx, [{ title: "Atlas", ebook: "atlas.epub" }])[0]!
  ctx.sqlite
    .prepare("UPDATE settings SET value = ? WHERE name = 'openRouterApiKey'")
    .run(JSON.stringify(await encryptSecret("synthetic")))
  const published = join(BOOK_MAPS_DIR, id)
  const previous = `${published}.tmp-crashed.previous`
  await mkdir(previous, { recursive: true })
  await writeFile(
    join(previous, "maps.json"),
    JSON.stringify({ ...textOnly, maps: [customMap] }),
  )
  await writeFile(join(previous, customMap.enhanced), "manual")
  await writeFile(join(previous, `${customMap.enhanced}.bak`), "older")
  const old = new Date(Date.now() - 2 * 60 * 60_000)
  await utimes(previous, old, old)
  const pool = vi.spyOn(Piscina.prototype, "run").mockResolvedValue(undefined)
  await backfillBookMaps(true)
  assert.equal(pool.mock.calls.length, 0)
  assert.equal(
    await readFile(join(published, customMap.enhanced), "utf8"),
    "manual",
  )
  assert.equal(
    await readFile(join(published, `${customMap.enhanced}.bak`), "utf8"),
    "older",
  )
})

it("does not resurrect a superseded rollback after a later removal", async () => {
  using ctx = setupTestDb()
  const id = seedBooks(ctx, [{ title: "Atlas", ebook: "atlas.epub" }])[0]!
  const published = join(BOOK_MAPS_DIR, id)
  const previous = `${published}.tmp-crashed.previous`
  await mkdir(previous, { recursive: true })
  await mkdir(published)
  await writeFile(join(previous, customMap.enhanced), "older")
  await writeFile(join(published, "maps.json"), JSON.stringify(textOnly))
  const pool = vi.spyOn(Piscina.prototype, "run").mockResolvedValue(undefined)
  await backfillBookMaps(true)
  await removeBookMaps(id as UUID)
  await backfillBookMaps()
  assert.equal(pool.mock.calls.length, 0)
  await assert.rejects(readdir(published), { code: "ENOENT" })
  assert.equal(
    await readFile(join(`${previous}.retained`, customMap.enhanced), "utf8"),
    "older",
  )
})

it.each(["{", '{"maps":[]}'])(
  "reports an invalid manifest without overwriting it or claiming success: %s",
  async (damaged) => {
    using ctx = setupTestDb()
    const id = seedBooks(ctx, [{ title: "Atlas", ebook: "atlas.epub" }])[0]!
    const published = join(BOOK_MAPS_DIR, id)
    await mkdir(published, { recursive: true })
    const path = join(published, "maps.json")
    const marker = join(BOOK_MAPS_DIR, "backfill-version")
    await writeFile(path, damaged)
    await writeFile(marker, "1\n")
    const pool = vi.spyOn(Piscina.prototype, "run").mockResolvedValue(undefined)
    const warn = vi.spyOn(logger, "warn")
    await backfillBookMaps(true)
    assert.equal(pool.mock.calls.length, 0)
    assert.equal(await readFile(path, "utf8"), damaged)
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ uuid: id }))
    await assert.rejects(readFile(marker), { code: "ENOENT" })
  },
)

it("leaves an incomplete manual install untouched instead of redrawing it", async () => {
  using ctx = setupTestDb()
  const id = seedBooks(ctx, [{ title: "Atlas", ebook: "atlas.epub" }])[0]!
  const published = join(BOOK_MAPS_DIR, id)
  await mkdir(published, { recursive: true })
  const enhanced = join(published, "1-enhanced.jpg")
  await writeFile(enhanced, "hand-lettered")
  const pool = vi.spyOn(Piscina.prototype, "run").mockResolvedValue(undefined)
  await backfillBookMaps(true)
  assert.equal(pool.mock.calls.length, 0)
  assert.equal(await readFile(enhanced, "utf8"), "hand-lettered")
  ctx.sqlite
    .prepare("UPDATE settings SET value = ? WHERE name = 'openRouterApiKey'")
    .run(JSON.stringify(await encryptSecret("synthetic")))
  await writeFile(join(published, "maps.json"), JSON.stringify(textOnly))
  await backfillBookMaps(true)
  assert.equal(pool.mock.calls.length, 0)
  assert.equal(await readFile(enhanced, "utf8"), "hand-lettered")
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
