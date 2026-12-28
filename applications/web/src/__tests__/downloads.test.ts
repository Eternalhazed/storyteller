// oxlint-disable storyteller/no-tmpdir
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import {
  cp,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { NextRequest } from "next/server"
import { describe, expect, it, onTestFinished } from "vitest"

import { GET as download } from "@/app/api/v2/books/[bookId]/files/route"
import { createZip, endZip, zipResponse } from "@/assets/zip"
import { getTrackInfo } from "@/audio"
import { createApiToken } from "@/database/apiTokens"
import { createAdminUser } from "@/database/users"
import { respondWithFile, streamPartialFile } from "@/utils/streamPartialFile"
import type { UUID } from "@/uuid"

import { seedBooks, setupTestDb } from "./harness/testDb"

const SIZE = 1024 * 1024
const fixtures = join(import.meta.dirname, "../__fixtures__")

async function directory() {
  const path = await mkdtemp(join(tmpdir(), "storyteller-download-"))
  onTestFinished(() => rm(path, { recursive: true, force: true }))
  return path
}

async function bigFile() {
  const path = join(await directory(), "book.epub")
  await writeFile(path, Buffer.alloc(SIZE, 7))
  return path
}

const whole = { start: 0, end: SIZE - 1 }

describe("respondWithFile", () => {
  it("closes the file for a HEAD request, whose body is never read", async () => {
    const file = await open(await bigFile())
    const response = await respondWithFile(
      new Request("http://localhost", { method: "HEAD" }),
      file,
      whole,
      { headers: { "Content-Length": `${SIZE}` } },
    )
    expect(file.fd).toBe(-1)
    expect(response.headers.get("Content-Length")).toBe(`${SIZE}`)
  })

  it("closes the file when the client left before the response was ready", async () => {
    const file = await open(await bigFile())
    await respondWithFile(
      new Request("http://localhost", { signal: AbortSignal.abort() }),
      file,
      whole,
      {},
    )
    expect(file.fd).toBe(-1)
  })

  it("closes the file when the client leaves before the body is read", async () => {
    const file = await open(await bigFile())
    const client = new AbortController()
    await respondWithFile(
      new Request("http://localhost", { signal: client.signal }),
      file,
      whole,
      {},
    )
    expect(file.fd).not.toBe(-1)
    client.abort()
    await expect.poll(() => file.fd).toBe(-1)
  })

  it("closes the file after sending all of it", async () => {
    const file = await open(await bigFile())
    const response = await respondWithFile(
      new Request("http://localhost"),
      file,
      whole,
      {},
    )
    expect((await response.arrayBuffer()).byteLength).toBe(SIZE)
    await expect.poll(() => file.fd).toBe(-1)
  })
})

it("answers an inverted range and an empty file without failing", async () => {
  const path = await bigFile()
  const inverted = await streamPartialFile(
    new Request("http://localhost", { headers: { Range: "bytes=10-5" } }),
    path,
  )
  expect(inverted.status).toBe(200)
  await inverted.body?.cancel()

  await writeFile(path, "")
  const empty = await streamPartialFile(new Request("http://localhost"), path)
  expect(empty.status).toBe(200)
  expect((await empty.arrayBuffer()).byteLength).toBe(0)
})

it("survives a cancelled zip download", async () => {
  const zip = createZip({ name: "info.txt", data: "x".repeat(SIZE) })
  const response = zipResponse(await endZip(zip), "books.zip")
  // An unhandled stream error would end the server, and fails this run.
  await response.body?.cancel(new Error("aborted"))
  await new Promise((resolve) => setTimeout(resolve, 20))
})

it("probes a file again after a failed probe", async () => {
  const path = join(await directory(), "track.mp3")
  await assert.rejects(getTrackInfo(path))
  await cp(join(fixtures, "mp3/mobydick_001_002_melville.mp3"), path)
  expect((await getTrackInfo(path)).duration).toBeGreaterThan(0)
})

it("reuses an audiobook package until the audiobook changes", async () => {
  const ctx = setupTestDb()
  onTestFinished(() => {
    ctx[Symbol.dispose]()
  })
  const audiobook = join(await directory(), "audio")
  await mkdir(audiobook)
  const track = join(audiobook, "01.mp3")
  await cp(join(fixtures, "mp3/mobydick_001_002_melville.mp3"), track)
  const bookId = seedBooks(ctx, [
    { title: `Package ${randomUUID()}`, audiobook },
  ])[0] as UUID
  await createAdminUser("download-test", "D", "download@example.com", "unused")
  const user = await ctx.db
    .selectFrom("user")
    .select("id")
    .executeTakeFirstOrThrow()
  const token = await createApiToken(user.id, "Download test", null)

  const request = async (headers?: Record<string, string>) => {
    const response = await download(
      new NextRequest(
        `http://localhost/api/v2/books/${bookId}/files?format=audiobook`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/audiobook+zip",
            ...headers,
          },
        },
      ),
      { params: Promise.resolve({ bookId }) },
    )
    assert.ok(response instanceof Response)
    const data = Buffer.from(await response.arrayBuffer())
    return { status: response.status, etag: response.headers.get("ETag"), data }
  }

  const [first, simultaneous] = await Promise.all([request(), request()])
  expect(first.status).toBe(200)
  expect(first.data.includes("manifest.json")).toBe(true)
  expect(simultaneous.etag).toBe(first.etag)
  assert.ok(first.data.equals(simultaneous.data))

  const resumed = await request({
    Range: "bytes=100-199",
    "If-Range": first.etag ?? "",
  })
  expect(resumed.status).toBe(206)
  assert.ok(resumed.data.equals(first.data.subarray(100, 200)))

  await writeFile(track, (await readFile(track)).subarray(0, 2 * SIZE))
  expect((await request()).etag).not.toBe(first.etag)
})
