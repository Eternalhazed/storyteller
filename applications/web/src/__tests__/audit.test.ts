import { randomUUID } from "node:crypto"

import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { type TestDbContext, setupTestDb } from "@/__tests__/harness/testDb"
import { GET as getAudit } from "@/app/api/v2/audit/route"
import { POST as searchRoute } from "@/app/api/v2/requests/search/route"
import { getAuditTrail, pruneAuditTrail, recordHelperTrace } from "@/audit"
import { NO_LIMITS } from "@/recommendations/limits"
import { type AcquisitionAdapter } from "@/requests/adapter"
import { type Release } from "@/requests/types"
import { type UUID } from "@/uuid"

let ctx: TestDbContext

beforeEach(() => {
  ctx = setupTestDb()
})

afterEach(() => {
  globalThis.bookRequestRuntime = undefined
  ctx[Symbol.dispose]()
})

async function user(admin: boolean): Promise<{ id: UUID; token: string }> {
  const { uuid: permission } = await ctx.db
    .insertInto("userPermission")
    .values({ bookRead: true, bookList: true, settingsUpdate: admin })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  const id = randomUUID()
  await ctx.db
    .insertInto("user")
    .values({ id, email: `${id}@example.com`, userPermissionUuid: permission })
    .execute()
  const token = randomUUID()
  await ctx.db
    .insertInto("session")
    .values({
      userId: id,
      sessionToken: token,
      expires: new Date(Date.now() + 60_000),
    })
    .execute()
  return { id, token }
}

function trace(readerText: string) {
  return {
    readerText,
    reply: "Here are some.",
    limits: NO_LIMITS,
    model: "claude-sonnet-5-5",
    toolCalls: [],
    dropped: [],
    picks: [],
    costMicrousd: 10,
    error: null,
  }
}

function readAudit(token: string, query: string) {
  return getAudit(
    new NextRequest(`http://localhost/api/v2/audit${query}`, {
      headers: { Authorization: `Bearer ${token}` },
    }),
    { params: Promise.resolve({}) },
  )
}

const facts: Release["facts"] = {
  narrators: null,
  abridged: null,
  dramatized: null,
  language: null,
  fileTypes: null,
  bitrateKbps: null,
  durationSeconds: null,
  pack: null,
  series: null,
  publishedYear: null,
}

function release(id: string, kind: Release["kind"], types: string[]): Release {
  return {
    source: "src",
    id,
    kind,
    title: "Royal Flash",
    authors: ["George MacDonald Fraser"],
    seeders: 4,
    size: 10,
    infohash: null,
    files: null,
    facts: { ...facts, fileTypes: { value: types, source: "field" } },
  }
}

describe("the audit trail", () => {
  it("snapshots the release list each time the request picker searches", async () => {
    const reader = await user(false)
    const adapter: AcquisitionAdapter = {
      search: (_work, kind) =>
        Promise.resolve(
          kind === "ebook"
            ? [
                release("e1", "ebook", ["epub"]),
                release("e2", "ebook", ["pdf"]),
              ]
            : [release("a1", "audio", ["m4b"])],
        ),
      inspect: () => Promise.reject(new Error("unused")),
      add: () => Promise.reject(new Error("unused")),
      status: () => Promise.resolve([]),
    }
    globalThis.bookRequestRuntime = {
      adapter,
      seedDir: "/seed",
      engine: null as never,
      ticking: null,
      asked: 0,
    }
    const work = { title: "Royal Flash", authors: ["George MacDonald Fraser"] }
    const response = await searchRoute(
      new NextRequest("http://localhost/api/v2/requests/search", {
        method: "POST",
        headers: { Authorization: `Bearer ${reader.token}` },
        body: JSON.stringify({ work }),
      }),
      { params: Promise.resolve({}) },
    )
    expect(response?.status).toBe(200)

    const [snapshot] = (await getAuditTrail(reader.id, 10)).releaseSearches
    expect(snapshot).toMatchObject({
      work,
      ebooks: [
        {
          source: "src",
          id: "e1",
          title: "Royal Flash",
          seeders: 4,
          fileTypes: ["epub"],
          excluded: null,
        },
        { id: "e2", fileTypes: ["pdf"], excluded: "No EPUB file" },
      ],
      audios: [{ id: "a1", fileTypes: ["m4b"], excluded: null }],
      recommended: {
        ebook: { source: "src", id: "e1" },
        audio: { source: "src", id: "a1" },
      },
    })
  })

  it("is deleted after 30 days", async () => {
    const reader = await user(false)
    await recordHelperTrace(reader.id, trace("old"))
    await recordHelperTrace(reader.id, trace("recent"))
    await ctx.db
      .insertInto("releaseSearchSnapshot")
      .values({
        userId: reader.id,
        work: JSON.stringify({ title: "Old", authors: [] }),
        recommended: JSON.stringify({ ebook: null, audio: null, reasons: [] }),
        createdAt: "2000-01-01 00:00:00",
      })
      .execute()
    await ctx.db
      .updateTable("helperTrace")
      .set({ createdAt: "2000-01-01 00:00:00" })
      .where("readerText", "=", "old")
      .execute()

    await pruneAuditTrail()
    const trail = await getAuditTrail(reader.id, 10)
    expect(trail.helperTurns.map((turn) => turn.readerText)).toEqual(["recent"])
    expect(trail.releaseSearches).toEqual([])
  })

  describe("GET /api/v2/audit", () => {
    it("is for admins only", async () => {
      const reader = await user(false)
      await recordHelperTrace(reader.id, trace("mine"))
      const response = await readAudit(reader.token, `?userId=${reader.id}`)
      expect(response?.status).toBe(403)
    })

    it("shows an admin one reader's trail at a time", async () => {
      const admin = await user(true)
      const reader = await user(false)
      const other = await user(false)
      await recordHelperTrace(reader.id, trace("reader's words"))
      await recordHelperTrace(other.id, trace("someone else's words"))

      const response = await readAudit(admin.token, `?userId=${reader.id}`)
      expect(response?.status).toBe(200)
      const body = (await response?.json()) as {
        userId: string
        helperTurns: { readerText: string; createdAt: string }[]
        releaseSearches: unknown[]
      }
      expect(body.userId).toBe(reader.id)
      expect(body.helperTurns.map((turn) => turn.readerText)).toEqual([
        "reader's words",
      ])
      expect(body.helperTurns[0]?.createdAt).toMatch(/Z$/)
      expect(body.releaseSearches).toEqual([])

      expect((await readAudit(admin.token, ""))?.status).toBe(400)
    })
  })
})
