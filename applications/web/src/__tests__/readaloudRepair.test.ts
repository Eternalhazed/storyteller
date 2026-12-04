// oxlint-disable storyteller/no-tmpdir
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createWriteStream } from "node:fs"
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pipeline } from "node:stream/promises"
import { MessageChannel } from "node:worker_threads"

import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { open } from "yauzl"
import { ZipFile } from "yazl"

import { Epub, MemoryAdapter } from "@storyteller/epub"
import {
  inspectReadaloud,
  normalizeReadaloudHrefs,
} from "@storyteller/epub/readaloud"

import { GET as download } from "@/app/api/v2/books/[bookId]/files/route"
import { POST as repair } from "@/app/api/v2/books/[bookId]/readaloud/repair/route"
import { fingerprintFile } from "@/assets/library/fingerprint"
import {
  getProcessedAudioFilepath,
  getTranscriptionsFilepath,
} from "@/assets/paths"
import { createApiToken } from "@/database/apiTokens"
import {
  createBookRequest,
  getBookRequest,
  updateBookRequest,
} from "@/database/bookRequests"
import {
  type BookRelationsUpdate,
  type BookUpdate,
  getBookDetails,
  getBookOrThrow,
  updateBook,
} from "@/database/books"
import { createJob, updateJob } from "@/database/jobs"
import { getSettings } from "@/database/settings"
import { ASSETS_DIR } from "@/directories"
import { retrySync } from "@/requests/service"
import type { UUID } from "@/uuid"
import { enqueueBookAlign } from "@/work/distributor"
import { buildRunConfig } from "@/work/runConfig"
import processBook from "@/work/worker"

import { seedBooks, setupTestDb, type TestDbContext } from "./harness/testDb"

vi.mock("@/work/distributor", () => ({ enqueueBookAlign: vi.fn() }))
const alignment = vi.hoisted(() => ({
  align: vi.fn<(input: string, output: string) => Promise<void>>(),
  ctcAlign: vi.fn(),
  emit: vi.fn(),
  markup: vi.fn(),
  processAudiobook: vi.fn(),
  transcribe: vi.fn(),
}))
vi.mock("@storyteller/align", () => alignment)

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(enqueueBookAlign).mockImplementation(async (bookUuid, restart) =>
    createJob({
      type: "book_align",
      bookUuid,
      restart,
      config: null,
      position: 0,
    }),
  )
})

const chapter = "Text/Name, Part % Intro.htm"
const chapterHref = "Text/Name%2C%20Part%20%25%20Intro.htm"
const audio = "Audio/Clip, One.mp3"
const audioHref = "Audio/Clip%2C%20One.mp3"
const smil = "Overlays/Clip.smil"
const invalid = "missing.mp3"

type FixtureOptions = {
  raw?: ("manifest" | "audio" | "text" | "textref" | "navigation")[]
  overlay?: "none" | "dangling" | "missing" | "empty"
  missingSource?: "audio" | "text"
}

async function writeReadaloud(filepath: string, options: FixtureOptions = {}) {
  const raw = options.raw ?? []
  const chapterRef = raw.includes("manifest") ? chapter : chapterHref
  const audioRef = raw.includes("audio") ? audio : audioHref
  const textRef = raw.includes("text") ? chapter : chapterHref
  const sequenceRef = raw.includes("textref") ? chapter : chapterHref
  const navRef = raw.includes("navigation") ? chapter : chapterHref
  const overlayId = options.overlay === "dangling" ? "unknown" : "smil"
  const overlayAttr =
    options.overlay === "none" ? "" : ` media-overlay="${overlayId}"`
  const zip = new ZipFile()
  zip.addBuffer(Buffer.from("application/epub+zip"), "mimetype", {
    compress: false,
  })
  zip.addBuffer(
    Buffer.from(`<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
    <rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles>
  </container>`),
    "META-INF/container.xml",
  )
  zip.addBuffer(
    Buffer.from(`<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid">
    <metadata><dc:identifier id="uid">test-id</dc:identifier><dc:title>Test Readaloud</dc:title><dc:language>en</dc:language></metadata>
    <manifest>
      <item id="chapter" href="${chapterRef}" media-type="application/xhtml+xml"${overlayAttr}/>
      <item id="audio" href="${audioHref}" media-type="audio/mpeg"/>
      <item id="smil" href="${smil}" media-type="application/smil+xml"/>
      <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
      <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    </manifest><spine toc="ncx"><itemref idref="chapter"/></spine>
  </package>`),
    "OPS/book.opf",
  )
  zip.addBuffer(
    Buffer.from(
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Test</title></head><body><p id="clip">Test</p></body></html>',
    ),
    `OPS/${chapter}`,
  )
  zip.addBuffer(Buffer.from([0xff, 0xfb, 0x90, 0x64]), `OPS/${audio}`, {
    compress: false,
  })
  zip.addBuffer(
    Buffer.from(`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
    <head><title>Test</title></head><body><nav epub:type="toc"><ol><li><a href="${navRef}#clip">Test</a></li></ol></nav></body>
  </html>`),
    "OPS/nav.xhtml",
  )
  zip.addBuffer(
    Buffer.from(
      `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint><content src="${navRef}#clip"/></navPoint></navMap></ncx>`,
    ),
    "OPS/toc.ncx",
  )
  if (options.overlay !== "missing") {
    zip.addBuffer(
      Buffer.from(`<smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops">
      <body><seq epub:textref="../${sequenceRef}">${
        options.overlay === "empty"
          ? ""
          : `<par>
      <text src="../${options.missingSource === "text" ? "missing.htm" : textRef}#clip"/>
      <audio src="../${options.missingSource === "audio" ? invalid : audioRef}" clipBegin="0s" clipEnd="1s"/>
      </par>`
      }</seq></body></smil>`),
      `OPS/${smil}`,
    )
  }
  zip.addEmptyDirectory("OPS/empty/")
  zip.end()
  await pipeline(zip.outputStream, createWriteStream(filepath))
}

async function zipNames(filepath: string): Promise<string[]> {
  const { promise, resolve, reject } = Promise.withResolvers<string[]>()
  open(filepath, (error, zip) => {
    if (error) {
      reject(error)
      return
    }
    const names: string[] = []
    zip.on("entry", (entry: { fileName: string }) => names.push(entry.fileName))
    zip.on("error", reject)
    zip.on("end", () => {
      resolve(names.sort())
    })
  })
  return await promise
}

async function addReader(ctx: TestDbContext) {
  const permission = await ctx.db
    .insertInto("userPermission")
    .values({ bookRead: true, bookList: true })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  const user = await ctx.db
    .insertInto("user")
    .values({
      email: `${randomUUID()}@example.com`,
      userPermissionUuid: permission.uuid,
    })
    .returning("id")
    .executeTakeFirstOrThrow()
  return {
    id: user.id,
    token: await createApiToken(user.id, "Reader test", null),
  }
}

async function setupBook(
  options: FixtureOptions & {
    noPair?: boolean
    missingFile?: boolean
    failed?: boolean
  } = {},
) {
  const ctx = setupTestDb({ cleanCacheAfterReadaloud: "false" })
  const title = `Repair ${randomUUID()}`
  const directory = join(ASSETS_DIR, title)
  const filepath = join(directory, "aligned", `${title}.epub`)
  const ebook = join(directory, "text", `${title}.epub`)
  const audiobook = join(directory, "audio")
  const [seeded] = seedBooks(ctx, [
    {
      title,
      ebook,
      ...(options.noPair ? {} : { audiobook }),
      readaloud: filepath,
    },
  ])
  assert.ok(seeded)
  const bookUuid = seeded as UUID
  await mkdir(dirname(filepath), { recursive: true })
  await mkdir(dirname(ebook), { recursive: true })
  await writeReadaloud(ebook)
  let fingerprint: string | null = null
  if (!options.missingFile) {
    await writeReadaloud(filepath, options)
    ;({ fingerprint } = await fingerprintFile(filepath))
  }
  await updateBook(
    bookUuid,
    { language: "en" },
    {
      readaloud: {
        fingerprint,
        currentStage: options.failed ? "TRANSCRIBE_CHAPTERS" : "SYNC_CHAPTERS",
        ...(options.failed && { status: "ERROR" }),
      },
    },
  )
  const reader = await addReader(ctx)
  const context = { params: Promise.resolve({ bookId: bookUuid }) }
  const url = `http://localhost/api/v2/books/${bookUuid}`
  return {
    ctx,
    bookUuid,
    directory,
    filepath,
    fingerprint,
    reader,
    async attempt(
      data: unknown = { reason: "device-error", fingerprint },
      token = reader.token,
    ) {
      const response = await repair(
        new NextRequest(`${url}/readaloud/repair`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(data),
        }),
        context,
      )
      assert.ok(response instanceof Response)
      return {
        status: response.status,
        body: (await response.json()) as { outcome?: string; message: string },
      }
    },
    async download(
      format: "readaloud" | "ebook",
      headers?: Record<string, string>,
    ) {
      const response = await download(
        new NextRequest(`${url}/files?format=${format}`, {
          headers: { Authorization: `Bearer ${reader.token}`, ...headers },
        }),
        context,
      )
      assert.ok(response instanceof Response)
      await response.arrayBuffer()
      return response
    },
    async [Symbol.asyncDispose]() {
      ctx[Symbol.dispose]()
      await rm(directory, { recursive: true, force: true })
    },
  }
}

describe("readaloud EPUB inspection", () => {
  it.each([
    [{ overlay: "none" }, "no-media-overlays"],
    [{ overlay: "dangling" }, "missing-overlay-item"],
    [{ overlay: "missing" }, "missing-smil-file"],
    [{ overlay: "empty" }, "empty-smil"],
    [{ missingSource: "audio" }, "missing-audio-src"],
    [{ missingSource: "text" }, "missing-text-src"],
    [{ raw: ["manifest"] }, "raw-href"],
    [{ raw: ["audio"] }, "raw-href"],
    [{ raw: ["text"] }, "raw-href"],
    [{ raw: ["textref"] }, "raw-href"],
  ] satisfies [FixtureOptions, string][])(
    "detects %j",
    async (options, kind) => {
      const directory = await mkdtemp(join(tmpdir(), "readaloud-inspect-"))
      try {
        const filepath = join(directory, "readaloud.epub")
        await writeReadaloud(filepath, options)
        expect(
          (await inspectReadaloud(filepath)).map((defect) => defect.kind),
        ).toEqual([kind])
      } finally {
        await rm(directory, { force: true, recursive: true })
      }
    },
  )

  it("separates missing files from unreadable archives", async () => {
    const directory = await mkdtemp(join(tmpdir(), "readaloud-unreadable-"))
    try {
      const filepath = join(directory, "readaloud.epub")
      expect(await inspectReadaloud(filepath)).toEqual([
        { kind: "missing-file" },
      ])
      await writeFile(filepath, "not an EPUB")
      expect(await inspectReadaloud(filepath)).toEqual([
        { kind: "unreadable-epub" },
      ])
    } finally {
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("normalizes OPF, SMIL, nav and NCX without renaming archive entries", async () => {
    await using fx = await setupBook({
      raw: ["manifest", "audio", "text", "textref", "navigation"],
    })
    const names = await zipNames(fx.filepath)
    expect(await normalizeReadaloudHrefs(fx.filepath)).toBe(true)
    expect(await inspectReadaloud(fx.filepath)).toEqual([])
    expect(await zipNames(fx.filepath)).toEqual(names)
    expect((await fingerprintFile(fx.filepath)).fingerprint).not.toBe(
      fx.fingerprint,
    )
    const updated = await readFile(fx.filepath)
    expect(await normalizeReadaloudHrefs(fx.filepath)).toBe(false)
    expect(await readFile(fx.filepath)).toEqual(updated)
    using epub = await Epub.using(MemoryAdapter).from(fx.filepath)
    expect(await epub.readItemContents("nav", "utf-8")).toContain(
      `${chapterHref}#clip`,
    )
    expect(await epub.readItemContents("ncx", "utf-8")).toContain(
      `${chapterHref}#clip`,
    )
    expect(await epub.readItemContents("audio")).toEqual(
      new Uint8Array([0xff, 0xfb, 0x90, 0x64]),
    )
  })
})

describe("POST book readaloud repair", () => {
  it("allows ordinary readers to fix hrefs, persists size and fingerprints full and partial downloads", async () => {
    await using fx = await setupBook({ raw: ["manifest", "text"] })
    expect(
      (await fx.download("readaloud")).headers.get("X-Readaloud-Fingerprint"),
    ).toBe(fx.fingerprint)
    expect((await fx.attempt()).body.outcome).toBe("fixed")
    const { readaloud } = await getBookOrThrow(fx.bookUuid)
    const { fileSize, fingerprint } = await fingerprintFile(fx.filepath)
    expect(fingerprint).not.toBe(fx.fingerprint)
    expect(readaloud).toMatchObject({ fileSize, fingerprint })
    const partial = await fx.download("readaloud", { Range: "bytes=0-3" })
    expect(partial.status).toBe(206)
    expect(partial.headers.get("X-Readaloud-Fingerprint")).toBe(fingerprint)
    expect(
      (await fx.download("ebook")).headers.has("X-Readaloud-Fingerprint"),
    ).toBe(false)
    expect(enqueueBookAlign).not.toHaveBeenCalled()
  })

  it("queues a repair rather than modifying a referenced read-aloud outside the book's assets", async () => {
    await using fx = await setupBook()
    const external = await mkdtemp(join(tmpdir(), "readaloud-reference-"))
    try {
      const filepath = join(external, "readaloud.epub")
      await writeReadaloud(filepath, { raw: ["manifest"] })
      const original = await readFile(filepath)
      await updateBook(fx.bookUuid, null, {
        readaloud: { filepath, currentStage: "SYNC_CHAPTERS" },
      })
      expect((await fx.attempt()).body.outcome).toBe("repairing")
      expect(enqueueBookAlign).toHaveBeenCalledExactlyOnceWith(
        fx.bookUuid,
        "sync",
        { repairReadaloud: true },
      )
      expect(await readFile(filepath)).toEqual(original)
    } finally {
      await rm(external, { recursive: true, force: true })
    }
  })

  it("omits the fingerprint header when the row has none", async () => {
    await using fx = await setupBook()
    await updateBook(fx.bookUuid, null, {
      readaloud: { fingerprint: null, currentStage: "SYNC_CHAPTERS" },
    })
    expect(
      (await fx.download("readaloud")).headers.has("X-Readaloud-Fingerprint"),
    ).toBe(false)
  })

  it("reports a device error without queuing when the file is healthy", async () => {
    await using fx = await setupBook()
    expect((await fx.attempt()).body.outcome).toBe("device")
    expect(enqueueBookAlign).not.toHaveBeenCalled()
  })

  it.each([
    { missingFile: true },
    { failed: true },
    { missingSource: "audio" },
  ] satisfies Parameters<typeof setupBook>[0][])(
    "queues resumable repair for %j",
    async (options) => {
      await using fx = await setupBook(options)
      expect((await fx.attempt()).body.outcome).toBe("repairing")
      expect(enqueueBookAlign).toHaveBeenCalledExactlyOnceWith(
        fx.bookUuid,
        "sync",
        { repairReadaloud: true },
      )
    },
  )

  it("reports the existing active job without spending the automatic re-sync", async () => {
    await using fx = await setupBook({ missingFile: true })
    const active = await createJob({
      type: "book_align",
      bookUuid: fx.bookUuid,
      restart: false,
      config: null,
      position: 1,
    })
    expect((await fx.attempt()).body.outcome).toBe("repairing")
    expect(enqueueBookAlign).not.toHaveBeenCalled()
    await updateJob(active.uuid, { status: "ERROR" })
    expect((await fx.attempt()).body.outcome).toBe("repairing")
    expect(enqueueBookAlign).toHaveBeenCalledTimes(1)
  })

  it("limits automatic re-sync per fingerprint and manual retries across users and fingerprints", async () => {
    await using fx = await setupBook({ failed: true })
    const other = await addReader(fx.ctx)
    const result = await fx.attempt()
    expect(result.body.outcome).toBe("repairing")
    await fx.ctx.db.updateTable("job").set({ status: "ERROR" }).execute()
    expect((await fx.attempt(undefined, other.token)).body.outcome).toBe(
      "unavailable",
    )
    expect(
      (
        await fx.attempt(
          { reason: "sync-failed", fingerprint: fx.fingerprint },
          other.token,
        )
      ).body.outcome,
    ).toBe("repairing")
    await fx.ctx.db.updateTable("job").set({ status: "ERROR" }).execute()
    expect(
      (await fx.attempt({ reason: "sync-failed", fingerprint: "different" }))
        .body.outcome,
    ).toBe("unavailable")
    expect(enqueueBookAlign).toHaveBeenCalledTimes(2)
    const attempts = await fx.ctx.db
      .selectFrom("readaloudRepairAttempt")
      .selectAll()
      .execute()
    expect(
      attempts.map(({ reason, outcome, countsTowardLimit, queuedResync }) => [
        reason,
        outcome,
        countsTowardLimit,
        queuedResync,
      ]),
    ).toEqual([
      ["device-error", "repairing", 1, 1],
      ["device-error", "unavailable", 1, 0],
      ["sync-failed", "repairing", 1, 1],
      ["sync-failed", "unavailable", 0, 0],
    ])
    await fx.ctx.db
      .updateTable("readaloudRepairAttempt")
      .set({ createdAt: "2000-01-01 00:00:00" })
      .execute()
    expect(
      (await fx.attempt({ reason: "device-error", fingerprint: "different" }))
        .body.outcome,
    ).toBe("repairing")
  })

  it("shares the daily repair limit between request retries and book repairs", async () => {
    await using fx = await setupBook({ failed: true })
    const collection = await fx.ctx.db
      .insertInto("collection")
      .values({ name: "Requests test" })
      .returning("uuid")
      .executeTakeFirstOrThrow()
    const request = await createBookRequest(
      {
        userId: fx.reader.id,
        bookUuid: fx.bookUuid,
        collectionUuid: collection.uuid,
        kind: "title",
        input: { text: "Book" },
        chosenWork: { title: "Book", authors: [] },
        ebookStatus: "ready",
        alignStatus: "failed",
      },
      { kind: "created", message: "Book requested" },
    )
    const first = await retrySync(fx.reader.id, request.uuid)
    expect(first.request.alignStatus).toBe("queued")
    const originalJobUuid = first.request.alignJobUuid!
    await updateJob(originalJobUuid, { status: "ERROR" })
    const failed = await updateBookRequest(request.uuid, {
      alignStatus: "failed",
      notified: ["sync-failed"],
    })
    for (let i = 0; i < 2; i++) {
      const { body } = await fx.attempt({ reason: "sync-failed" })
      expect(body).toEqual({ outcome: "repairing", message: first.message })
      await fx.ctx.db.updateTable("job").set({ status: "ERROR" }).execute()
    }
    const { body } = await fx.attempt({ reason: "sync-failed" })
    expect(body.outcome).toBe("unavailable")
    await expect(retrySync(fx.reader.id, request.uuid)).rejects.toMatchObject({
      code: "daily-limit",
      status: 429,
      message: body.message,
    })
    expect(await getBookRequest(request.uuid)).toMatchObject({
      alignStatus: "failed",
      alignJobUuid: failed.alignJobUuid,
      notified: failed.notified,
    })
    expect(enqueueBookAlign).toHaveBeenCalledTimes(3)
  })

  it("still enforces the fingerprint budget after 24 hours", async () => {
    await using fx = await setupBook({ failed: true })
    expect((await fx.attempt()).body.outcome).toBe("repairing")
    await fx.ctx.db.updateTable("job").set({ status: "ERROR" }).execute()
    await fx.ctx.db
      .updateTable("readaloudRepairAttempt")
      .set({ createdAt: "2000-01-01 00:00:00" })
      .execute()
    expect((await fx.attempt()).body.outcome).toBe("unavailable")
    expect(enqueueBookAlign).toHaveBeenCalledTimes(1)
  })

  it("does not create duplicate active jobs under simultaneous automatic requests", async () => {
    await using fx = await setupBook({ failed: true })
    const attempts = await Promise.all([
      fx.attempt(),
      fx.attempt(),
      fx.attempt(),
      fx.attempt(),
    ])
    expect(
      attempts.filter(({ body }) => body.outcome === "repairing"),
    ).toHaveLength(3)
    expect(
      attempts.filter(({ body }) => body.outcome === "unavailable"),
    ).toHaveLength(1)
    expect(enqueueBookAlign).toHaveBeenCalledTimes(1)
  })

  it("rejects invalid requests and returns unavailable without a format pair", async () => {
    await using fx = await setupBook({ noPair: true })
    expect((await fx.attempt({ reason: "no" })).status).toBe(400)
    expect(
      (await fx.attempt({ reason: "device-error", error: "x".repeat(2001) }))
        .status,
    ).toBe(400)
    expect((await fx.attempt()).body.outcome).toBe("unavailable")
    expect(enqueueBookAlign).not.toHaveBeenCalled()
  })

  it("returns 404 to a signed-in reader who cannot see the book", async () => {
    await using fx = await setupBook()
    const collection = await fx.ctx.db
      .insertInto("collection")
      .values({ name: "Private", public: false })
      .returning("uuid")
      .executeTakeFirstOrThrow()
    await fx.ctx.db
      .insertInto("bookToCollection")
      .values({ bookUuid: fx.bookUuid, collectionUuid: collection.uuid })
      .execute()
    expect((await fx.attempt()).status).toBe(404)
    expect(
      await fx.ctx.db
        .selectFrom("readaloudRepairAttempt")
        .selectAll()
        .execute(),
    ).toEqual([])
  })
})

it("projects the latest failed alignment job only when the readaloud is in ERROR and no active alignment exists", async () => {
  await using fx = await setupBook()
  const newJob = (type: "book_align" | "book_xray" = "book_align") =>
    createJob({
      type,
      bookUuid: fx.bookUuid,
      restart: false,
      config: null,
      position: 0,
    })
  const old = await newJob()
  await updateJob(old.uuid, { status: "ERROR", error: "old" })
  const latest = await newJob()
  await updateJob(latest.uuid, { status: "ERROR", error: "missing-audio-src" })
  expect((await getBookOrThrow(fx.bookUuid)).processingJob).toBeNull()
  await updateBook(fx.bookUuid, null, {
    readaloud: { status: "ERROR", currentStage: "SYNC_CHAPTERS" },
  })
  const xray = await newJob("book_xray")
  expect((await getBookOrThrow(fx.bookUuid)).processingJob).toMatchObject({
    uuid: latest.uuid,
    error: "missing-audio-src",
  })
  await updateJob(xray.uuid, { status: "ERROR" })
  const active = await newJob()
  // Force a newer failure timestamp so the active-job priority, not date order, wins.
  await fx.ctx.db
    .updateTable("job")
    .set({ createdAt: "2099-01-01" })
    .where("uuid", "=", latest.uuid)
    .execute()
  expect((await getBookOrThrow(fx.bookUuid)).processingJob?.uuid).toBe(
    active.uuid,
  )
})

it("projects the same server progress for legacy and current syncs in book details", async () => {
  await using fx = await setupBook({ failed: true })
  await updateBook(fx.bookUuid, null, {
    readaloud: {
      status: "ERROR",
      currentStage: "SYNC_CHAPTERS",
      stageProgress: 1.1,
    },
  })
  expect(await getBookDetails(fx.bookUuid, fx.reader.id)).toMatchObject({
    processingJob: null,
    legacySync: {
      overall: 1,
      stageLabel: "Matching text to narration",
      etaSeconds: null,
    },
  })

  const job = await createJob({
    type: "book_align",
    bookUuid: fx.bookUuid,
    restart: "sync",
    config: null,
    position: 0,
  })
  await updateJob(job.uuid, {
    status: "RUNNING",
    stage: "SYNC_CHAPTERS",
    progress: 0.5,
    startedAt: new Date(Date.now() - 180_000).toISOString(),
    progressEstimate: {
      weights: {
        SPLIT_TRACKS: 0.2,
        TRANSCRIBE_CHAPTERS: 0.6,
        SYNC_CHAPTERS: 0.2,
      },
      startStage: "SYNC_CHAPTERS",
    },
  })
  const details = await getBookDetails(fx.bookUuid, fx.reader.id)
  expect(details).toMatchObject({
    legacySync: null,
    processingJob: {
      uuid: job.uuid,
      progress: 0.5,
      overall: 0.9,
      stageLabel: "Matching text to narration",
    },
  })
  expect(details?.processingJob?.etaSeconds).toBeGreaterThan(0)
  expect(details?.processingJob).not.toHaveProperty("progressEstimate")
})

it.each([
  {
    label: "refuses broken narration and reuses complete transcriptions",
    completeCache: true,
    valid: false,
  },
  {
    label: "returns to transcription when one track is missing its output",
    completeCache: false,
    valid: false,
  },
  {
    label: "normalizes an otherwise valid read-aloud before publishing",
    completeCache: true,
    valid: true,
  },
])("the worker $label", async ({ completeCache, valid }) => {
  await using fx = await setupBook()
  const original = await readFile(fx.filepath)
  const book = await getBookOrThrow(fx.bookUuid)
  const transcriptions = getTranscriptionsFilepath(book)
  const processed = getProcessedAudioFilepath(book)
  await mkdir(transcriptions, { recursive: true })
  await mkdir(processed, { recursive: true })
  await writeFile(
    join(transcriptions, completeCache ? "track.json" : "other.json"),
    "{}",
  )
  await writeFile(join(processed, "track.mp3"), "cache")
  alignment.align.mockImplementation(async (_in, output) => {
    await writeReadaloud(
      output,
      valid
        ? { raw: ["manifest", "audio", "text", "textref"] }
        : { missingSource: "audio" },
    )
  })
  const { port1, port2 } = new MessageChannel()
  const changes: string[] = []
  port2.on(
    "message",
    (message: {
      requestId: UUID
      update: BookUpdate | null
      relations: BookRelationsUpdate
    }) => {
      if (message.relations.readaloud?.status)
        changes.push(message.relations.readaloud.status)
      void updateBook(fx.bookUuid, message.update, message.relations).then(
        (updated) => {
          port2.postMessage({ requestId: message.requestId, book: updated })
        },
      )
    },
  )
  try {
    const run = processBook({
      bookUuid: fx.bookUuid,
      jobUuid: randomUUID(),
      restart: "sync",
      config: buildRunConfig(await getSettings(), "en", {
        repairReadaloud: true,
      }),
      port: port1,
    })
    if (valid) {
      await run
      const { fingerprint, fileSize } = await fingerprintFile(fx.filepath)
      expect(fingerprint).not.toBe(fx.fingerprint)
      expect(changes).toContain("ALIGNED")
      expect((await getBookOrThrow(fx.bookUuid)).readaloud).toMatchObject({
        status: "ALIGNED",
        fingerprint,
        fileSize,
      })
      expect(await inspectReadaloud(fx.filepath)).toEqual([])
    } else {
      await expect(run).rejects.toThrow(
        "Invalid generated readaloud: missing-audio-src",
      )
      expect(changes).not.toContain("ALIGNED")
      expect((await getBookOrThrow(fx.bookUuid)).readaloud?.status).toBe(
        "ERROR",
      )
      expect(await readFile(fx.filepath)).toEqual(original)
    }
    expect(alignment.align).toHaveBeenCalledTimes(1)
    expect(alignment.transcribe).toHaveBeenCalledTimes(completeCache ? 0 : 1)
    expect(await readdir(dirname(fx.filepath))).toHaveLength(1)
  } finally {
    port1.close()
    port2.close()
  }
})
