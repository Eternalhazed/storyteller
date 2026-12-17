import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { rm } from "node:fs/promises"
import { join } from "node:path"

import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  seedUser,
  setupTestDb,
  type TestDbContext,
} from "@/__tests__/harness/testDb"
import { POST } from "@/app/api/v2/helper/antique-map/route"
import { createApiToken } from "@/database/apiTokens"
import { CACHE_DIR } from "@/directories"
import { createAntiqueMap } from "@/images/antiqueMap"
import { encryptSecret } from "@/secrets"

vi.mock(import("@/images/antiqueMap"), async (importOriginal) => ({
  ...(await importOriginal()),
  createAntiqueMap: vi.fn(),
}))

const generate = vi.mocked(createAntiqueMap)
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
const users: string[] = []
let ctx: TestDbContext
let token: string

async function addReader(bookRead = true) {
  const id = randomUUID()
  users.push(id)
  seedUser(ctx, id)
  ctx.sqlite
    .prepare(
      `UPDATE user_permission SET book_read = ? WHERE uuid = (SELECT user_permission_uuid FROM "user" WHERE id = ?)`,
    )
    .run(Number(bookRead), id)
  return createApiToken(id, "Test reader", null)
}

beforeEach(async () => {
  ctx = setupTestDb({ openRouterApiKey: await encryptSecret("synthetic") })
  token = await addReader()
  generate.mockReset().mockResolvedValue(jpeg)
})

afterEach(async () => {
  ctx[Symbol.dispose]()
  for (const id of users) {
    await rm(join(CACHE_DIR, "antique-v1", id), {
      recursive: true,
      force: true,
    })
  }
  users.length = 0
  vi.restoreAllMocks()
})

async function post(
  body: BodyInit = "map",
  headers: Record<string, string> = {},
  bearer = token,
) {
  const response = await POST(
    new NextRequest("http://localhost/api/v2/helper/antique-map", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/octet-stream",
        "X-Map-Edition": "antique-v1",
        ...headers,
      },
      body,
    }),
    { params: Promise.resolve({}) },
  )
  assert.ok(response instanceof Response)
  return response
}

describe("POST /api/v2/helper/antique-map", () => {
  it("requires a reader, explicit edition and a raw map before spending", async () => {
    expect((await post("map", {}, "st_invalid")).status).toBe(401)
    expect((await post("map", {}, await addReader(false))).status).toBe(403)
    expect((await post("map", { "X-Map-Edition": "" })).status).toBe(400)
    const json = await post("{}", { "Content-Type": "application/json" })
    expect(json.status).toBe(415)
    expect((await post("")).status).toBe(400)
    ctx.sqlite
      .prepare("DELETE FROM settings WHERE name = 'openRouterApiKey'")
      .run()
    expect((await post()).status).toBe(503)
    expect(generate).not.toHaveBeenCalled()
  })

  it("limits both declared and streamed uploads to 16 MiB", async () => {
    const limit = 16 * 1024 * 1024
    const declared = await post("map", { "Content-Length": String(limit + 1) })
    expect(declared.status).toBe(413)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(limit))
        controller.enqueue(new Uint8Array(1))
        controller.close()
      },
    })
    expect((await post(stream)).status).toBe(413)
    expect(generate).not.toHaveBeenCalled()
  })

  it("shares one generation and private cached JPEG only within a reader", async () => {
    const started = Promise.withResolvers<undefined>()
    const finish = Promise.withResolvers<Buffer>()
    generate.mockImplementationOnce(() => {
      started.resolve(undefined)
      return finish.promise
    })
    const first = post()
    await Promise.race([
      started.promise,
      first.then((response) => {
        throw new Error(`Request ended before generation: ${response.status}`)
      }),
    ])
    const duplicate = post()
    const busy = await post("other map")
    finish.resolve(jpeg)
    expect(busy.status).toBe(429)
    for (const response of await Promise.all([first, duplicate, post()])) {
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toBe("image/jpeg")
      expect(response.headers.get("cache-control")).toBe("private, no-store")
      expect(Buffer.from(await response.arrayBuffer())).toEqual(jpeg)
    }
    expect(generate).toHaveBeenCalledTimes(1)
    expect((await post("map", {}, await addReader())).status).toBe(200)
    expect(generate).toHaveBeenCalledTimes(2)
  })

  it("hides errors, releases failures and counts attempts in the rolling hour", async () => {
    generate.mockRejectedValueOnce(new Error("private provider detail"))
    const failed = await post()
    expect(failed.status).toBe(500)
    expect(await failed.text()).not.toContain("private provider detail")
    expect((await post()).status).toBe(200)
    for (let i = 0; i < 10; i++) {
      expect((await post(String(i))).status).toBe(200)
    }
    expect((await post("new")).status).toBe(429)
    expect((await post()).status).toBe(200)
    expect(generate).toHaveBeenCalledTimes(12)
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_001)
    expect((await post("new")).status).toBe(200)
    expect(generate).toHaveBeenCalledTimes(13)
  })
})
