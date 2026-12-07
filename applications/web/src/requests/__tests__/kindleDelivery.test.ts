/**
 * A requested ebook only shared as a Kindle file, delivered end to end: a
 * real MOBI in a read-only seed folder is converted by Calibre in staging,
 * imported by copy, upgraded to EPUB 3, and the seed folder stays exactly
 * as it was. Runs where STORYTELLER_EBOOK_CONVERT_PATH names Calibre's
 * `ebook-convert`.
 */
import assert from "node:assert"
import { execFile } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { cwd } from "node:process"
import { promisify } from "node:util"

import Db from "better-sqlite3"
import { afterAll, beforeAll, describe, it, vi } from "vitest"

import { Epub, MemoryAdapter } from "@storyteller/epub"

import { setEbookImportHandler } from "@/assets/library/scanner/ebook-import"
import { getBookRequest } from "@/database/bookRequests"
import { getBook } from "@/database/books"
import { replaceDatabase } from "@/database/connection"
import { createKyselyDb } from "@/database/factory"
import { migrate } from "@/database/migrate"
import { type AcquisitionAdapter } from "@/requests/adapter"
import { RequestEngine } from "@/requests/engine"
import { createRequest, setRequestCollection } from "@/requests/service"
import { type Release, type TorrentStatus } from "@/requests/types"

// A disposable data directory, set before any server module reads it.
const { dataDir, converter } = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const dataDir = mkdtempSync(join(tmpdir(), "storyteller-kindle-data-"))
  process.env["STORYTELLER_DATA_DIR"] = dataDir
  return { dataDir, converter: process.env["STORYTELLER_EBOOK_CONVERT_PATH"] }
})

// Metadata lookups go online; not part of delivery.
vi.mock("@/work/seriesLookup", () => ({
  lookUpSeriesForNewBook: () => Promise.resolve(),
}))

const HASH = "c".repeat(40)
const MOBI = "Moby Dick/Moby Dick.mobi"
const FIXTURE = join(
  cwd(),
  "src",
  "__fixtures__",
  "books",
  "ebooks",
  "moby-dick",
  "moby-dick.epub",
)

type Tree = Record<string, { sha256: string; mtimeMs: number }>

async function listTree(root: string): Promise<Tree> {
  const files: Tree = {}
  for (const entry of await readdir(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    files[relative(root, path)] = {
      sha256: createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
      mtimeMs: (await stat(path)).mtimeMs,
    }
  }
  return files
}

describe.runIf(converter)("a Kindle-only ebook request", () => {
  const seedDir = join(dataDir, "seed")
  const folder = join(seedDir, "src", HASH)
  let sqlite: Db.Database
  let stagingDir: string
  let seedBefore: Tree
  let adapter: AcquisitionAdapter
  const reader = randomUUID()
  const shelf = randomUUID()

  beforeAll(async () => {
    // a real MOBI of a public-domain book, made by Calibre itself
    await mkdir(join(folder, "Moby Dick"), { recursive: true })
    await promisify(execFile)(converter!, [FIXTURE, join(folder, MOBI)], {
      env: { ...process.env, QT_QPA_PLATFORM: "offscreen" },
      timeout: 240_000,
    })
    await chmod(join(folder, MOBI), 0o444)
    seedBefore = await listTree(seedDir)
    stagingDir = await mkdtemp(join(tmpdir(), "kindle-staging-"))

    const size = (await stat(join(folder, MOBI))).size
    const release: Release = {
      source: "src",
      id: "kindle",
      kind: "ebook",
      title: "Moby Dick",
      authors: ["Herman Melville"],
      seeders: 5,
      size,
      infohash: HASH,
      files: [{ path: MOBI, size }],
      facts: {
        narrators: null,
        abridged: null,
        dramatized: null,
        language: null,
        fileTypes: { value: ["mobi"], source: "files" },
        bitrateKbps: null,
        durationSeconds: null,
        pack: null,
        series: null,
        publishedYear: null,
      },
    }
    const torrent: TorrentStatus = {
      infohash: HASH,
      progress: 1,
      bytesDone: size,
      seedersConnected: 1,
      state: "seeding",
      folder: `src/${HASH}`,
      files: [{ path: MOBI, size, progress: 1, wanted: true }],
    }
    adapter = {
      search: () => Promise.resolve([release]),
      inspect: () => Promise.resolve(release),
      add: () => Promise.resolve({ infohash: HASH, alreadyPresent: false }),
      status: () => Promise.resolve([torrent]),
    }

    sqlite = new Db(join(dataDir, "storyteller.db"))
    sqlite.function("uuid", () => randomUUID())
    sqlite.pragma("foreign_keys = ON")
    replaceDatabase(createKyselyDb(sqlite))
    await migrate()
    const permission = randomUUID()
    sqlite
      .prepare(
        `INSERT INTO user_permission (uuid, book_list, book_read) VALUES (?, 1, 1)`,
      )
      .run(permission)
    sqlite
      .prepare(
        `INSERT INTO "user" (id, user_permission_uuid, email) VALUES (?, ?, ?)`,
      )
      .run(reader, permission, "reader@example.com")
    sqlite
      .prepare(`INSERT INTO collection (uuid, name, public) VALUES (?, ?, 0)`)
      .run(shelf, "Shelf")
    sqlite
      .prepare(
        `INSERT INTO collection_to_user (user_id, collection_uuid) VALUES (?, ?)`,
      )
      .run(reader, shelf)
    await setRequestCollection(reader, shelf)
    setEbookImportHandler(undefined)
  }, 300_000)

  afterAll(async () => {
    sqlite.close()
    await rm(dataDir, { recursive: true, force: true })
    await rm(stagingDir, { recursive: true, force: true })
  })

  it("is converted, imported as EPUB 3, and leaves the seed folder untouched", async () => {
    const request = await createRequest(
      reader,
      {
        kind: "title",
        input: { text: "Moby Dick" },
        work: { title: "Moby Dick", authors: ["Herman Melville"] },
        ebook: { source: "src", id: "kindle", kind: "ebook" },
      },
      adapter,
    )
    const engine = new RequestEngine({
      adapter,
      seedDir,
      stagingDir,
      notify: () => Promise.resolve(),
    })
    for (let pass = 0; pass < 3; pass++) await engine.tick()

    const delivered = await getBookRequest(request.uuid)
    assert.strictEqual(
      delivered?.ebookStatus,
      "ready",
      delivered?.ebookError ?? "",
    )
    const book = await getBook(request.bookUuid)
    assert.ok(book?.ebook?.filepath)
    assert.match(book.ebook.filepath, /\.epub$/)
    assert.ok(!book.ebook.filepath.startsWith(seedDir))
    // an EPUB 2 would not open here: the import upgraded Calibre's output
    using epub = await Epub.using(MemoryAdapter).from(book.ebook.filepath)
    assert.match((await epub.getTitle()) ?? "", /Moby/)
    assert.deepStrictEqual(
      book.collections.map((collection) => collection.uuid),
      [shelf],
    )

    assert.deepStrictEqual(await listTree(seedDir), seedBefore)
    assert.deepStrictEqual(await readdir(stagingDir), [])
  }, 300_000)
})
