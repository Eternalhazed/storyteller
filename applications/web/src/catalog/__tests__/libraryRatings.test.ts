import { randomUUID } from "node:crypto"

import { NextRequest } from "next/server"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { type TestDbContext, setupTestDb } from "@/__tests__/harness/testDb"
import { GET as getBook } from "@/app/api/v2/books/[bookId]/route"
import { GET as listBooks } from "@/app/api/v2/books/route"
import { refreshStaleLibraryRatings } from "@/catalog/libraryRatings"
import { type UUID } from "@/uuid"

const NOW = Date.UTC(2026, 0, 15)
const DAY = 86_400_000
const AUTHOR = "M. Writer"
const ASIN = "RECORDING1"
const RATING = { average: 4.5, count: 40, reviews: 3, asin: ASIN }
const fetch = vi.fn<(url: URL) => Promise<Response>>()
let ctx: TestDbContext

beforeEach(() => {
  ctx = setupTestDb()
  fetch.mockReset()
  vi.stubGlobal("fetch", fetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
  ctx[Symbol.dispose]()
})

async function book(title: string, author?: string) {
  const { uuid } = await ctx.db
    .insertInto("book")
    .values({ title, language: "en-US", assetDir: title })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  if (author) {
    const creator = await ctx.db
      .insertInto("creator")
      .values({ name: author, fileAs: author })
      .returning("uuid")
      .executeTakeFirstOrThrow()
    await ctx.db
      .insertInto("bookToCreator")
      .values({ bookUuid: uuid, creatorUuid: creator.uuid, role: "aut" })
      .execute()
  }
  return uuid
}

async function storedRating(bookUuid: UUID) {
  return ctx.db
    .selectFrom("bookCatalogRating")
    .select(["asin", "rating", "checkedAt"])
    .where("bookUuid", "=", bookUuid)
    .executeTakeFirstOrThrow()
}

function edition(
  asin: string,
  count: number,
  fields: {
    title?: string
    author?: string
    format?: string
    language?: string
  } = {},
) {
  return {
    asin,
    title: fields.title ?? "A New Voyage",
    authors: [{ name: fields.author ?? AUTHOR }],
    format_type: fields.format ?? "unabridged",
    language: fields.language ?? "english",
    rating: {
      overall_distribution: { average_rating: 4.5, num_ratings: count },
      num_reviews: 3,
    },
  }
}

it("uses the audiobook's Audible ASIN without searching for another edition", async () => {
  const bookUuid = await book("A New Voyage", AUTHOR)
  const { uuid: audiobookUuid } = await ctx.db
    .insertInto("audiobook")
    .values({ bookUuid, filepath: "audiobook" })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  const { uuid: identifierTypeUuid } = await ctx.db
    .insertInto("identifierType")
    .values({ name: "Audible", kind: "audible" })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  await ctx.db
    .insertInto("identifier")
    .values([
      { bookUuid, identifierTypeUuid, value: "NOTTHECOPY" },
      {
        bookUuid,
        audiobookUuid,
        identifierTypeUuid,
        value: ASIN.toLowerCase(),
      },
    ])
    .execute()
  fetch.mockResolvedValueOnce(Response.json({ products: [edition(ASIN, 40)] }))

  await refreshStaleLibraryRatings(NOW)

  const [call] = fetch.mock.calls
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(call?.[0].searchParams.get("asins")).toBe(ASIN)
  expect(call?.[0].searchParams.get("response_groups")).toBe("rating")
  expect(await storedRating(bookUuid)).toEqual({
    asin: ASIN,
    rating: RATING,
    checkedAt: NOW,
  })
})

it("chooses the most-rated full matching edition and rejects title-only matches", async () => {
  const rated = await book("A New Voyage", AUTHOR)
  const noMatch = await book("Another Voyage", "Another Author")
  fetch.mockImplementation((url) =>
    Promise.resolve(
      Response.json({
        products:
          url.searchParams.get("title") === "A New Voyage"
            ? [
                edition(ASIN, 40),
                edition("WRONGLANG1", 1000, { language: "french" }),
                edition("WRONGAUTH1", 2000, { author: "M. Writes" }),
                edition("ABRIDGED01", 3000, { format: "abridged" }),
                edition("WRONGTITLE", 4000, { title: "A Longer Voyage" }),
                edition("BESTCOPY01", 350),
              ]
            : [edition("WRONGAUTH1", 1000, { title: "Another Voyage" })],
      }),
    ),
  )

  await refreshStaleLibraryRatings(NOW)

  expect(await storedRating(rated)).toMatchObject({
    rating: { asin: "BESTCOPY01", count: 350 },
  })
  expect(await storedRating(noMatch)).toEqual({
    asin: null,
    rating: null,
    checkedAt: NOW,
  })
})

it("rates a full-cast unabridged edition without accepting adaptations", async () => {
  const title = "The Golden Compass"
  const author = "Philip Pullman"
  const bookUuid = await book(title, author)
  fetch.mockResolvedValueOnce(
    Response.json({
      products: [
        edition("SOLOCOPY01", 300, { title, author }),
        {
          ...edition("FULLCAST01", 2000, { title, author }),
          subtitle: "Full Cast Recording",
        },
        edition("ADAPTATION", 5000, {
          title: `${title} (1 of 2) [Dramatized Adaptation]`,
          author,
        }),
      ],
    }),
  )

  await refreshStaleLibraryRatings(NOW)

  expect(await storedRating(bookUuid)).toMatchObject({
    rating: { asin: "FULLCAST01", count: 2000 },
  })
})

it.each([
  {
    title: "Moby Dick; Or, The Whale",
    main: "Moby Dick",
    other: "Moby Dick Revisited",
    author: "Herman Melville",
  },
  {
    title: "Dune",
    main: "Dune",
    other: "Dune Messiah",
    author: "Frank Herbert",
  },
])(
  "rates $title without requiring a subtitle or accepting $other",
  async ({ title, main, other, author }) => {
    const bookUuid = await book(title, author)
    fetch.mockResolvedValueOnce(
      Response.json({
        products: [
          edition("FIRSTCOPY1", 400, { title, author }),
          edition("BESTCOPY01", 2000, { title: main, author }),
          edition("OTHERBOOK1", 5000, { title: other, author }),
        ],
      }),
    )

    await refreshStaleLibraryRatings(NOW)

    expect(await storedRating(bookUuid)).toMatchObject({
      rating: { asin: "BESTCOPY01", count: 2000 },
    })
  },
)

it("skips fresh books, preserves old ratings on failure and retries no-match weekly", async () => {
  const rated = await book("A New Voyage", AUTHOR)
  const noMatch = await book("Another Voyage", "Another Author")
  await ctx.db
    .insertInto("bookCatalogRating")
    .values([
      {
        bookUuid: rated,
        asin: ASIN,
        rating: JSON.stringify(RATING),
        checkedAt: NOW,
      },
      { bookUuid: noMatch, asin: null, rating: null, checkedAt: NOW },
    ])
    .execute()

  await refreshStaleLibraryRatings(NOW + DAY - 1)
  expect(fetch).not.toHaveBeenCalled()

  fetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
  await refreshStaleLibraryRatings(NOW + DAY)
  expect(await storedRating(rated)).toEqual({
    asin: ASIN,
    rating: RATING,
    checkedAt: NOW,
  })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0]?.[0].searchParams.get("asins")).toBe(ASIN)

  fetch.mockResolvedValueOnce(Response.json({ products: [edition(ASIN, 120)] }))
  await refreshStaleLibraryRatings(NOW + 7 * DAY - 1)
  expect(await storedRating(rated)).toMatchObject({ rating: { count: 120 } })
  expect(await storedRating(noMatch)).toMatchObject({ checkedAt: NOW })
  expect(fetch).toHaveBeenCalledTimes(2)

  fetch.mockResolvedValueOnce(Response.json({ products: [] }))
  await refreshStaleLibraryRatings(NOW + 7 * DAY)
  expect(fetch.mock.calls[2]?.[0].searchParams.get("title")).toBe(
    "Another Voyage",
  )
  expect(await storedRating(noMatch)).toMatchObject({
    checkedAt: NOW + 7 * DAY,
  })
})

it("returns a nullable listenerRating in the v2 list and detail without calling Audible", async () => {
  const reader = randomUUID()
  const token = randomUUID()
  const permission = await ctx.db
    .insertInto("userPermission")
    .values({ bookList: true, bookRead: true })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  await ctx.db
    .insertInto("user")
    .values({
      id: reader,
      email: "reader@example.com",
      userPermissionUuid: permission.uuid,
    })
    .execute()
  await ctx.db
    .insertInto("session")
    .values({
      userId: reader,
      sessionToken: token,
      expires: new Date(Date.now() + 60_000),
    })
    .execute()

  const rated = await book("Rated")
  const unrated = await book("Unrated")
  const hidden = await book("Not shared")
  const { uuid: collectionUuid } = await ctx.db
    .insertInto("collection")
    .values({ name: "Public books", public: true })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  const { uuid: privateShelf } = await ctx.db
    .insertInto("collection")
    .values({ name: "Private books", public: false })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  await ctx.db
    .insertInto("bookToCollection")
    .values([
      { bookUuid: rated, collectionUuid },
      { bookUuid: unrated, collectionUuid },
      { bookUuid: hidden, collectionUuid: privateShelf },
    ])
    .execute()
  await ctx.db
    .updateTable("book")
    .set({ rating: 4 })
    .where("uuid", "=", rated)
    .execute()
  await ctx.db
    .insertInto("bookCatalogRating")
    .values(
      [rated, hidden].map((bookUuid) => ({
        bookUuid,
        asin: ASIN,
        rating: JSON.stringify(RATING),
        checkedAt: NOW,
      })),
    )
    .execute()
  const headers = { Authorization: `Bearer ${token}` }
  const baseUrl = "http://localhost/api/v2/books"
  const list = await listBooks(new NextRequest(baseUrl, { headers }), {
    params: Promise.resolve({}),
  })
  expect(list?.status).toBe(200)
  const listed: unknown = await list?.json()
  expect(listed).toHaveLength(2)
  expect(listed).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        uuid: rated,
        listenerRating: RATING,
        rating: 4,
      }),
      expect.objectContaining({
        uuid: unrated,
        listenerRating: null,
        rating: null,
      }),
    ]),
  )

  for (const [bookId, listenerRating] of [
    [rated, RATING],
    [unrated, null],
  ] as const) {
    const detail = await getBook(
      new NextRequest(`${baseUrl}/${bookId}`, { headers }),
      { params: Promise.resolve({ bookId }) },
    )
    expect(detail?.status).toBe(200)
    expect(await detail?.json()).toMatchObject({ uuid: bookId, listenerRating })
  }
  const detail = await getBook(
    new NextRequest(`${baseUrl}/${hidden}`, { headers }),
    { params: Promise.resolve({ bookId: hidden }) },
  )
  expect(detail?.status).toBe(404)
  expect(fetch).not.toHaveBeenCalled()
})
