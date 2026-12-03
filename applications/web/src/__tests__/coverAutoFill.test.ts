import assert from "node:assert"
import { join } from "node:path"
import { cwd } from "node:process"

import {
  type CoverCandidate,
  type CoverDownloadQuery,
  type CoverSearchQuery,
} from "@storyteller-platform/nodekit"
import { beforeEach, describe, it, vi } from "vitest"

import { seedBooks, setupTestDb } from "@/__tests__/harness/testDb"
import { extractCoverFromEpub } from "@/assets/covers"
import { fillMissingCovers, titleMatch } from "@/coverAutoFill"
import { getBook } from "@/database/books"
import { setFormatCover } from "@/database/images"
import { ingestImage } from "@/images/ingest"
import { type UUID } from "@/uuid"

const nodekit = vi.hoisted(() => ({
  covers: [] as CoverCandidate[],
  searches: [] as CoverSearchQuery[],
  downloads: [] as CoverDownloadQuery[],
  bytes: null as Buffer | null,
  searchError: null as Error | null,
}))

vi.mock("@/services/nodekitService", () => ({
  getNodeKit: () => ({
    coverSearch: (query: CoverSearchQuery) => {
      nodekit.searches.push(query)
      return nodekit.searchError
        ? Promise.reject(nodekit.searchError)
        : Promise.resolve(nodekit.covers)
    },
    download: (query: CoverDownloadQuery) => {
      assert.ok(nodekit.bytes)
      nodekit.downloads.push(query)
      return Promise.resolve({
        filename: "cover.jpg",
        contentType: "image/jpeg",
        url: query.url,
        width: 0,
        height: 0,
        bytes: nodekit.bytes,
      })
    },
  }),
}))

const AUDIO: CoverCandidate = {
  id: "apple-audio",
  provider: "apple",
  mediaKind: "audiobook",
  title: "Moby Dick (Unabridged)",
  url: "https://is1-ssl.mzstatic.com/moby-dick.jpg",
}

const EBOOK: CoverCandidate = {
  id: "apple-ebook",
  provider: "apple",
  mediaKind: "ebook",
  title: "Moby-Dick: or, The Whale",
  url: "https://is1-ssl.mzstatic.com/moby-dick-ebook.jpg",
}

beforeEach(async () => {
  const cover = await extractCoverFromEpub(
    join(cwd(), "src/__fixtures__/books/ebooks/moby-dick/moby-dick.epub"),
  )
  assert.ok(cover)
  nodekit.bytes = Buffer.from(cover.data)
  nodekit.covers = []
  nodekit.searches = []
  nodekit.downloads = []
  nodekit.searchError = null
})

async function bookOf(bookUuid: UUID) {
  const book = await getBook(bookUuid)
  assert.ok(book)
  return book
}

describe("titleMatch", () => {
  it("accepts edition notes and a subtitle the book's title leaves out", () => {
    assert.strictEqual(titleMatch("Moby Dick", "Moby Dick (Unabridged)"), 0)
    assert.strictEqual(titleMatch("Moby Dick", "Moby-Dick: or, The Whale"), 1)
    assert.strictEqual(titleMatch("Whale Road", "The Whale Road"), 0)
    assert.strictEqual(
      titleMatch("Sharpe's Regiment", "Sharpe's Regiment (#8)"),
      0,
    )
  })

  it("rejects other books of the same series or name", () => {
    assert.strictEqual(
      titleMatch("Halo: The Fall of Reach", "Halo: First Strike"),
      null,
    )
    assert.strictEqual(
      titleMatch(
        "The Lord of the Rings: The Two Towers",
        "The Lord of the Rings",
      ),
      null,
    )
    assert.strictEqual(titleMatch("Dune (Book 1)", "Dune (Book 2)"), null)
    assert.strictEqual(titleMatch("Sharpe's Eagle", "Sharpe's Gold"), null)
  })
})

describe("fillMissingCovers", () => {
  it("fills each blank side with the same title's cover of that kind", async () => {
    using ctx = setupTestDb()
    const [bookUuid] = seedBooks(ctx, [
      {
        title: "Moby Dick",
        ebook: "/tmp/moby-dick.epub",
        audiobook: "/tmp/moby-dick",
      },
    ]) as [UUID]
    nodekit.covers = [
      { ...AUDIO, id: "sequel", title: "Moby Dick 2", url: "https://x/2.jpg" },
      { ...EBOOK, id: "other", title: "Billy Budd", url: "https://x/b.jpg" },
      { ...EBOOK, title: "Moby Dick" },
      AUDIO,
    ]

    const result = await fillMissingCovers(await bookOf(bookUuid))

    assert.deepStrictEqual(result, {
      filled: ["text", "audio"],
      copied: [],
      unmatched: [],
      incomplete: false,
    })
    assert.deepStrictEqual(
      nodekit.downloads.map((download) => download.url),
      [EBOOK.url, AUDIO.url],
    )
    const book = await bookOf(bookUuid)
    assert.ok(book.ebook?.cover)
    assert.ok(book.audiobook?.cover)
  })

  it("uses the same book's other cover rather than none, and never another title's", async () => {
    using ctx = setupTestDb()
    const [audiobookOnly, unknown] = seedBooks(ctx, [
      { title: "Moby Dick", audiobook: "/tmp/moby-dick" },
      { title: "Typee", ebook: "/tmp/typee.epub" },
    ]) as [UUID, UUID]
    nodekit.covers = [EBOOK]

    const filled = await fillMissingCovers(await bookOf(audiobookOnly))
    assert.deepStrictEqual(filled.filled, ["audio"])
    const unmatched = await fillMissingCovers(await bookOf(unknown))
    assert.deepStrictEqual(unmatched.unmatched, ["text"])
    assert.strictEqual((await bookOf(unknown)).ebook?.cover, null)
  })

  it("gives a read-along its ebook's cover without searching", async () => {
    using ctx = setupTestDb()
    const [bookUuid] = seedBooks(ctx, [
      {
        title: "Moby Dick",
        ebook: "/tmp/moby-dick.epub",
        readaloud: "/tmp/moby-dick-readaloud.epub",
      },
    ]) as [UUID]
    assert.ok(nodekit.bytes)
    const image = await ingestImage(nodekit.bytes, { sourceName: "a.jpg" })
    assert.ok(image)
    await setFormatCover("ebook", bookUuid, {
      imageUuid: image.uuid,
      origin: "extracted",
    })

    const result = await fillMissingCovers(await bookOf(bookUuid))

    assert.deepStrictEqual(result.copied, ["text"])
    assert.strictEqual(nodekit.searches.length, 0)
    const book = await bookOf(bookUuid)
    assert.strictEqual(book.readaloud?.cover?.sha256, book.ebook?.cover?.sha256)
  })

  it("leaves a cover removed on purpose removed", async () => {
    using ctx = setupTestDb()
    const [bookUuid] = seedBooks(ctx, [
      { title: "Moby Dick", ebook: "/tmp/moby-dick.epub" },
    ]) as [UUID]
    await setFormatCover("ebook", bookUuid, {
      imageUuid: null,
      origin: "cleared",
    })
    nodekit.covers = [EBOOK]

    const result = await fillMissingCovers(await bookOf(bookUuid))

    assert.deepStrictEqual(result.filled, [])
    assert.strictEqual(nodekit.searches.length, 0)
  })

  it("reports a provider it could not search, and stops on a rate limit", async () => {
    using ctx = setupTestDb()
    const [bookUuid] = seedBooks(ctx, [
      { title: "Moby Dick", ebook: "/tmp/moby-dick.epub" },
    ]) as [UUID]

    nodekit.searchError = new Error("networkError")
    const result = await fillMissingCovers(await bookOf(bookUuid))
    assert.strictEqual(result.incomplete, true)
    assert.deepStrictEqual(result.unmatched, ["text"])

    nodekit.searchError = new Error("rateLimited")
    await assert.rejects(fillMissingCovers(await bookOf(bookUuid)))
  })
})
