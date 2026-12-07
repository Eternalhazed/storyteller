import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { type TestDbContext, setupTestDb } from "@/__tests__/harness/testDb"
import {
  type Community,
  DirectorySchema,
  chooseCommunities,
  communityDirectory,
  communityStatuses,
  discoverCommunities,
  refreshCommunities,
  setCommunitiesForTests,
} from "@/recommendations/communities"

import directory from "./subreddits.fixture.json"

const COMMUNITIES = DirectorySchema.parse(directory).subreddits
const NONE = new Map<string, "active" | "quiet" | "private" | "missing">()

function choose(
  text: string,
  named: string | null = null,
  genres: string[] = [],
  statuses = NONE,
) {
  return chooseCommunities(COMMUNITIES, statuses, { text, named, genres })
}

describe("choosing Reddit communities", () => {
  it("loads the directory, ignoring the curator's notes", () => {
    expect(COMMUNITIES).toHaveLength(15)
    expect(COMMUNITIES[0]).not.toHaveProperty("notes")
  })

  it("parses the shipped directory, each community once", () => {
    setCommunitiesForTests(undefined)
    const names = communityDirectory().map((each) => each.name.toLowerCase())
    expect(names.length).toBeGreaterThan(0)
    expect(new Set(names).size).toBe(names.length)
  })

  it("puts the named series' community first, even a quiet one, then topic communities, plus the two busiest general ones", () => {
    expect(
      choose("Napoleonic naval series like Hornblower", "Hornblower"),
    ).toEqual({
      niche: ["Hornblower"],
      topics: ["Napoleon"],
      general: ["books", "suggestmeabook"],
      uncovered: [],
    })
  })

  it("prefers the named author's community and the most specific genre tags", () => {
    expect(choose("progression fantasy like Cradle", "Cradle").niche).toEqual([
      "Iteration110Cradle",
      "litrpg",
      "ProgressionFantasy",
    ])
  })

  it("matches by genre alone only a community wholly about the asked genres", () => {
    expect(
      choose("Napoleonic naval series like Hornblower", "Hornblower", [
        "historical fiction",
      ]).niche,
    ).toEqual(["Hornblower", "HistoricalFiction"])
  })

  it("reads WWI as ww1 and adds genre communities the model names", () => {
    expect(
      choose("WWI military fiction series", null, ["historical fiction"]),
    ).toMatchObject({ niche: ["HistoricalFiction"], topics: ["ww1"] })
  })

  it("never offers a series community for its genre alone", () => {
    expect(choose("Napoleonic naval adventure").niche).toEqual([])
  })

  it("skips private and vanished communities and puts quiet ones after busy ones", () => {
    const statuses = new Map([
      ["iteration110cradle", "private" as const],
      ["litrpg", "quiet" as const],
    ])
    expect(
      choose("progression fantasy like Cradle", "Cradle", [], statuses).niche,
    ).toEqual(["ProgressionFantasy", "Fantasy", "litrpg"])
  })

  it("names the genres no listed community covers", () => {
    expect(
      choose("hopeful climate futures", null, ["solarpunk", "horror"])
        .uncovered,
    ).toEqual(["solarpunk"])
  })
})

describe("finding and checking communities through FetchLayer", () => {
  let ctx: TestDbContext
  let calls: { endpoint: string; body: Record<string, unknown> }[]
  /** community-details answers by name: activity, or an HTTP status. */
  let details: Record<string, number | { status: number }>

  beforeEach(() => {
    ctx = setupTestDb()
    calls = []
    details = {}
    // The Reddit client always sends a JSON string body.
    type JsonInit = RequestInit & { body: string }
    vi.stubGlobal("fetch", (url: string, init: JsonInit) => {
      const endpoint = url.split("/").at(-1) ?? ""
      const body = JSON.parse(init.body) as Record<string, unknown>
      calls.push({ endpoint, body })
      if (endpoint === "search-communities") {
        return Promise.resolve(
          Response.json({
            pagesScraped: 1,
            items: [
              ["SolarpunkBooks", "Books and stories about solarpunk futures"],
              ["SolarpunkQuiet", "Reading solarpunk novels together"],
              ["solarpunk", "Solarpunk art, gardens and aesthetics"],
              ["SolarpunkSpice", "Solarpunk romance novels", true],
              ["SolarpunkGone", "Solarpunk fiction club"],
              ["SolarpunkFacts", "Solarpunk nonfiction books"],
            ].map(([name, description, nsfw]) => ({
              subreddit: name,
              title: name,
              descriptionText: description,
              nsfw: nsfw ?? false,
            })),
          }),
        )
      }
      const answer = details[String(body["subreddit"])] ?? 500
      return Promise.resolve(
        typeof answer === "number"
          ? Response.json({
              subreddit: body["subreddit"],
              nsfw: false,
              weeklyContributions: answer,
              weeklyVisitors: 100,
            })
          : new Response(null, { status: answer.status }),
      )
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    setCommunitiesForTests(undefined)
    ctx[Symbol.dispose]()
  })

  it("discovers only busy communities about reading the genre, and caches the answer for 30 days", async () => {
    details = {
      SolarpunkBooks: 300,
      SolarpunkQuiet: 5,
      SolarpunkGone: { status: 404 },
    }
    expect(await discoverCommunities("key", "solarpunk")).toEqual({
      names: ["SolarpunkBooks"],
      // The search, and the two communities that exist.
      credits: 3,
    })
    expect(
      calls.map((call) => call.body["subreddit"] ?? call.body["query"]),
    ).toEqual([
      "solarpunk books",
      "SolarpunkBooks",
      "SolarpunkQuiet",
      "SolarpunkGone",
    ])

    calls = []
    expect(await discoverCommunities("key", "Solarpunk")).toEqual({
      names: ["SolarpunkBooks"],
      credits: 0,
    })
    expect(calls).toEqual([])

    ctx.sqlite
      .prepare(
        "UPDATE catalog_cache SET fetched_at = fetched_at - ? WHERE key LIKE 'reddit-discover:%'",
      )
      .run(31 * 86_400_000)
    await discoverCommunities("key", "solarpunk")
    expect(calls.length).toBeGreaterThan(0)
  })

  it("checks each listed community's activity once a month, a few at a time, and flags the gone, private and quiet ones", async () => {
    const listed = (name: string): Community => ({
      name,
      kind: "genre",
      genres: ["fantasy"],
      subgenres: [],
      authors: [],
      series: [],
      members: 1000,
      weeklyVisitors: 1000,
      weeklyContributions: 100,
      verifiedAt: "2026-12-06",
    })
    setCommunitiesForTests(
      ["Busy", "Hushed", "Locked", "Banned", "Flaky"].map(listed),
    )
    details = {
      Busy: 50,
      Hushed: 3,
      Locked: { status: 403 },
      Banned: { status: 404 },
      Flaky: { status: 503 },
    }

    expect(await refreshCommunities("key", 2)).toBe(2)
    expect(calls).toHaveLength(2)
    expect(await refreshCommunities("key")).toBe(0)
    expect(await communityStatuses()).toEqual(
      new Map([
        ["busy", "active"],
        ["hushed", "quiet"],
        ["locked", "private"],
        ["banned", "missing"],
      ]),
    )

    // Only the check that failed is tried again within the month.
    calls = []
    await refreshCommunities("key")
    expect(calls.map((call) => call.body["subreddit"])).toEqual(["Flaky"])

    ctx.sqlite
      .prepare(
        "UPDATE catalog_cache SET fetched_at = fetched_at - ? WHERE key LIKE 'reddit-status:%'",
      )
      .run(31 * 86_400_000)
    calls = []
    await refreshCommunities("key")
    expect(calls).toHaveLength(5)
  })
})
