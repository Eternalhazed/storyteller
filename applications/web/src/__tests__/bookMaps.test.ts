import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { NextRequest } from "next/server"
import { it } from "vitest"

import { GET as image } from "@/app/api/v2/books/[bookId]/maps/[file]/route"
import { GET, HEAD } from "@/app/api/v2/books/[bookId]/maps/route"
import { BOOK_MAPS_DIR } from "@/assets/bookMaps"
import { deleteBook } from "@/database/books"
import { createAdminUser } from "@/database/users"
import type { UUID } from "@/uuid"

import { seedBooks, setupTestDb } from "./harness/testDb"

async function fixture() {
  const ctx = setupTestDb()
  const bookId = seedBooks(ctx, [{ title: "Atlas" }])[0]! as UUID
  const directory = join(BOOK_MAPS_DIR, bookId)
  await createAdminUser("maps-test", "Maps", "maps@example.com", "unused")
  const { id } = await ctx.db
    .selectFrom("user")
    .select("id")
    .executeTakeFirstOrThrow()
  const token = randomUUID()
  await ctx.db
    .insertInto("session")
    .values({
      userId: id,
      sessionToken: token,
      expires: new Date(Date.now() + 60_000),
    })
    .execute()
  return {
    ctx,
    bookId,
    directory,
    async request(file?: string, etag?: string, method = "GET", auth = true) {
      const headers = new Headers()
      if (auth) headers.set("Authorization", `Bearer ${token}`)
      if (etag) headers.set("If-None-Match", etag)
      const req = new NextRequest(
        `http://localhost:8001/api/v2/books/${bookId}/maps${file ? `/${encodeURIComponent(file)}` : ""}`,
        { headers, method },
      )
      const response =
        file !== undefined
          ? await image(req, { params: Promise.resolve({ bookId, file }) })
          : await (method === "HEAD" ? HEAD : GET)(req, {
              params: Promise.resolve({ bookId }),
            })
      assert.ok(response instanceof Response)
      return response
    },
    async publish() {
      await mkdir(directory, { recursive: true })
      const manifest = {
        schemaVersion: 1,
        generator: { version: 1, decider: null },
        maps: [
          {
            id: "1",
            title: "Map",
            width: 300,
            height: 150,
            original: "1-original.png",
            enhanced: "1-enhanced.jpg",
          },
        ],
      }
      await writeFile(join(directory, "maps.json"), JSON.stringify(manifest))
      await writeFile(join(directory, "1-original.png"), "original")
      await writeFile(join(directory, "1-enhanced.jpg"), "enhanced")
      return manifest
    },
    async [Symbol.asyncDispose]() {
      await rm(directory, { recursive: true, force: true })
      ctx[Symbol.dispose]()
    },
  }
}

it("distinguishes unavailable from processed, revalidates manifest and images, and removes files on deletion", async () => {
  await using book = await fixture()
  assert.equal((await book.request(undefined, "*")).status, 404)
  assert.equal((await book.request(undefined, undefined, "HEAD")).body, null)
  const manifest = await book.publish()
  for (const [file, type, content] of [
    [undefined, "application/json", JSON.stringify(manifest)],
    ["1-original.png", "image/png", "original"],
    ["1-enhanced.jpg", "image/jpeg", "enhanced"],
  ] as const) {
    const response = await book.request(file)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("Content-Type"), type)
    assert.equal(response.headers.get("Cache-Control"), "private, no-cache")
    assert.equal(await response.text(), content)
    const tag = response.headers.get("ETag")
    assert.ok(tag)
    const cached = await book.request(file, `"other", W/${tag}`)
    assert.equal(cached.status, 304)
    assert.equal(cached.body, null)
    if (!file) {
      const head = await book.request(undefined, undefined, "HEAD")
      assert.equal(head.headers.get("ETag"), tag)
      assert.equal(head.body, null)
      assert.equal((await book.request(undefined, tag, "HEAD")).status, 304)
    }
  }
  await writeFile(
    join(book.directory, "maps.json"),
    JSON.stringify({ ...manifest, maps: [] }),
  )
  assert.deepEqual(await (await book.request()).json(), {
    ...manifest,
    maps: [],
  })
  assert.equal((await book.request("1-original.png", "*")).status, 404)
  await deleteBook(book.bookId)
  await assert.rejects(stat(book.directory), { code: "ENOENT" })
})

it("rejects traversal, bad filenames and files not named by the manifest", async () => {
  await using book = await fixture()
  await book.publish()
  await writeFile(join(book.directory, "2-original.jpg"), "not public")
  for (const file of [
    "..\\1-original.png",
    "../maps.json",
    "%2e%2e%2fmaps.json",
    "maps.json",
    "./1-original.png",
    "2-original.jpg",
    "100-original.png",
    "1-original.png\n",
    "1-original.PNG",
    "",
  ]) {
    assert.equal((await book.request(file, "*")).status, 404, file)
  }
})

it("checks bookRead and book visibility on both endpoints before honoring cache tags", async () => {
  await using book = await fixture()
  await book.publish()
  for (const file of [undefined, "1-original.png"])
    assert.equal((await book.request(file, "*", "GET", false)).status, 401)
  book.ctx.sqlite.exec("UPDATE user_permission SET book_read=0")
  for (const file of [undefined, "1-original.png"])
    assert.equal((await book.request(file, "*")).status, 403)
  book.ctx.sqlite.exec(
    "UPDATE user_permission SET book_read=1; DELETE FROM book_access",
  )
  for (const file of [undefined, "1-original.png"])
    assert.equal((await book.request(file, "*")).status, 404)
})
