import { randomUUID } from "node:crypto"

import { NextRequest } from "next/server"
import { afterEach, beforeEach, expect, it } from "vitest"

import { type TestDbContext, setupTestDb } from "@/__tests__/harness/testDb"
import { GET as getListing } from "@/app/api/v2/series/[uuid]/catalog/route"
import { GET as getSummaries } from "@/app/api/v2/series/catalogs/route"
import { setCatalogForTests } from "@/catalog"
import { type SeriesCatalogResult } from "@/catalog/seriesListing"
import { refreshStaleSeriesSummaries } from "@/catalog/seriesSummary"
import { type SeriesSummariesResponse } from "@/catalog/seriesSummaryTypes"
import { createBookRequest, updateBookRequest } from "@/database/bookRequests"
import { getSeries } from "@/database/series"
import { type ChosenWork } from "@/requests/types"
import { type UUID } from "@/uuid"

import {
  FakeCatalog,
  fakeUniverse,
  privateShelf,
  seedLibraryBook,
  seedReader,
  work,
} from "./fixtures"

let ctx: TestDbContext
let reader: UUID
let shelf: UUID

const name = "Aubrey/Maturin"
const author = "Patrick O'Brian"

beforeEach(() => {
  ctx = setupTestDb()
  reader = seedReader(ctx, "reader")
  shelf = privateShelf(ctx, reader)
  const universe = fakeUniverse()
  const main = universe.aubrey.series
  const announced = work("audible:AM5", "The Fifth Voyage", author, {
    coverUrl: "https://example.com/cover.jpg",
    releaseDate: "2999-10-01",
    ids: {},
  })
  main.books.push({ position: 5, work: announced })
  const alternate = work("audible:OTHER1", "A Different Voyage", author, {
    series: [{ key: "audible:OTHER", name, position: 1 }],
  })
  const catalog = new FakeCatalog({
    ...universe,
    works: [alternate, ...universe.works, announced],
    series: [
      {
        ...main,
        key: "audible:OTHER",
        books: [{ position: 1, work: alternate }],
      },
      ...universe.series,
    ],
  })
  setCatalogForTests(catalog)
})

afterEach(() => {
  setCatalogForTests(null)
  ctx[Symbol.dispose]()
})

async function sessionHeaders(userId?: UUID) {
  const headers = new Headers()
  if (userId) {
    const sessionToken = randomUUID()
    await ctx.db
      .insertInto("session")
      .values({
        userId,
        sessionToken,
        expires: new Date(Date.now() + 60_000),
      })
      .execute()
    headers.set("Authorization", `Bearer ${sessionToken}`)
  }
  return headers
}

async function fetchListing(seriesUuid: UUID, userId?: UUID) {
  const response = await getListing(
    new NextRequest(`http://localhost/api/v2/series/${seriesUuid}/catalog`, {
      headers: await sessionHeaders(userId),
    }),
    { params: Promise.resolve({ uuid: seriesUuid }) },
  )
  if (!response) throw new Error("Expected a response from the series catalog")
  return response
}

async function fetchSummaries(userId: UUID): Promise<SeriesSummariesResponse> {
  const response = await getSummaries(
    new NextRequest("http://localhost/api/v2/series/catalogs", {
      headers: await sessionHeaders(userId),
    }),
    { params: Promise.resolve({}) },
  )
  if (!response) throw new Error("Expected a response from series catalogs")
  expect(response.status).toBe(200)
  return (await response.json()) as SeriesSummariesResponse
}

async function request(
  chosenWork: ChosenWork,
  userId = reader,
  collectionUuid = shelf,
) {
  return await createBookRequest(
    {
      userId,
      collectionUuid,
      kind: "title",
      input: { text: chosenWork.title },
      chosenWork,
      bookUuid: randomUUID(),
      ebookStatus: "downloading",
    },
    { kind: "requested", message: "Requested a book" },
  )
}

it("selects the listing with the reader's books and annotates every main position", async () => {
  const first = seedLibraryBook(ctx, {
    shelf,
    title: "A local title for the first book",
    author,
    series: { name, position: 1 },
  })
  const third = seedLibraryBook(ctx, {
    shelf,
    title: "H.M.S. Surprise: A Novel",
    author,
    series: { name, position: 3 },
  })
  await ctx.db
    .updateTable("bookToSeries")
    .set({ position: null })
    .where("bookUuid", "=", third)
    .execute()
  const [series] = await getSeries(reader)
  if (!series) throw new Error("Expected a visible series")
  const second = await request({ title: "Post Captain", authors: [author] })
  const fourth = await request({
    title: "The Mauritius Command",
    authors: [author],
  })
  await updateBookRequest(fourth.uuid, { closedAt: "2024-01-01 00:00:00" })

  const other = seedReader(ctx, "another-reader")
  const otherShelf = privateShelf(ctx, other)
  seedLibraryBook(ctx, {
    shelf: otherShelf,
    title: "The Mauritius Command",
    author,
    series: { name, position: 4 },
  })
  await request(
    { title: "The Mauritius Command", authors: [author] },
    other,
    otherShelf,
  )

  const response = await fetchListing(series.uuid, reader)
  expect(response.status).toBe(200)
  const listing = (await response.json()) as SeriesCatalogResult
  expect(listing.status).toBe("found")
  if (listing.status !== "found") throw new Error("Expected a catalog listing")
  expect(listing.name).toBe(name)
  expect(
    listing.books.map(({ position, bookUuid, requestUuid, released }) => [
      position,
      bookUuid,
      requestUuid,
      released,
    ]),
  ).toEqual([
    [1, first, null, true],
    [2, null, second.uuid, true],
    [3, third, null, true],
    [4, null, null, true],
    [5, null, null, false],
  ])
  expect(listing.books.at(-1)).toMatchObject({
    coverUrl: "https://example.com/cover.jpg",
    releaseDate: "2999-10-01",
    work: {
      title: "The Fifth Voyage",
      authors: [author],
      series: { name, position: 5 },
      language: "en",
      ids: { catalog: "audible:AM5" },
    },
  })
})

it("places the reader's book by title when the library numbers the series differently", async () => {
  const surprise = seedLibraryBook(ctx, {
    shelf,
    title: "H.M.S. Surprise",
    author,
    series: { name, position: 1 },
  })
  const [series] = await getSeries(reader)
  if (!series) throw new Error("Expected a visible series")
  const listing = (await (
    await fetchListing(series.uuid, reader)
  ).json()) as SeriesCatalogResult
  if (listing.status !== "found") throw new Error("Expected a catalog listing")
  expect(
    listing.books.map(({ position, bookUuid }) => [position, bookUuid]),
  ).toEqual([
    [1, null],
    [2, null],
    [3, surprise],
    [4, null],
    [5, null],
  ])
  const stored = await fetchSummaries(reader)
  expect(stored.series).toMatchObject([
    {
      uuid: series.uuid,
      status: "found",
      books: [1, 2, 3, 4, 5].map((position) => ({ position })),
    },
  ])
  expect(stored.series[0]?.copies).toEqual({ [surprise]: 3 })
})

it("returns not_found for a visible series without a catalog listing", async () => {
  seedLibraryBook(ctx, {
    shelf,
    title: "First Book",
    author: "Obscure Author",
    series: { name: "Unlisted Series", position: 1 },
  })
  const [series] = await getSeries(reader)
  if (!series) throw new Error("Expected a visible series")
  expect(await fetchSummaries(reader)).toEqual({ series: [] })
  const response = await fetchListing(series.uuid, reader)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    status: "not_found",
    name: "Unlisted Series",
  })
  const stored = await fetchSummaries(reader)
  expect(stored.series[0]?.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/)
  expect(stored.series).toMatchObject([
    {
      uuid: series.uuid,
      status: "not_found",
      books: [],
      copies: {},
    },
  ])
})

it("does not return a private series to other readers or signed-out callers", async () => {
  seedLibraryBook(ctx, {
    shelf,
    title: "Master and Commander",
    author,
    series: { name, position: 1 },
  })
  const [series] = await getSeries(reader)
  if (!series) throw new Error("Expected a visible series")
  expect(
    (await fetchListing(series.uuid, seedReader(ctx, "another-reader"))).status,
  ).toBe(404)
  expect((await fetchListing(series.uuid)).status).toBe(401)
})

it("uses visible titles, not a private book, to decide who claims a catalog position", async () => {
  const renamed = seedLibraryBook(ctx, {
    shelf,
    title: "Local title of the first voyage",
    author,
    series: { name, position: 1 },
  })
  const other = seedReader(ctx, "other")
  const privateCopy = seedLibraryBook(ctx, {
    shelf: privateShelf(ctx, other),
    title: "Master and Commander",
    author,
    series: { name, position: 2 },
  })
  const [series] = await getSeries(reader)
  if (!series) throw new Error("Expected a visible series")
  const listing = (await (
    await fetchListing(series.uuid, reader)
  ).json()) as SeriesCatalogResult
  if (listing.status !== "found") throw new Error("Expected a catalog listing")
  expect(listing.books[0]?.bookUuid).toBe(renamed)
  expect((await fetchSummaries(reader)).series[0]?.copies).toEqual({
    [renamed]: 1,
  })
  expect((await fetchSummaries(other)).series[0]?.copies).toEqual({
    [privateCopy]: 1,
  })
})

it("refreshes each series daily and only sends current copies to the reader who can see them", async () => {
  const ownCopy = seedLibraryBook(ctx, {
    shelf,
    title: "H.M.S. Surprise",
    author,
    series: { name, position: 1 },
  })
  const other = seedReader(ctx, "another-reader")
  const otherShelf = privateShelf(ctx, other)
  const otherCopy = seedLibraryBook(ctx, {
    shelf: otherShelf,
    title: "HMS Surprise",
    author,
    series: { name, position: 3 },
  })
  seedLibraryBook(ctx, {
    shelf: otherShelf,
    title: "Terms of Enlistment",
    author: "Marko Kloos",
    series: { name: "Frontlines", position: 1 },
  })
  const [shared] = await getSeries(reader)
  if (!shared) throw new Error("Expected a visible series")

  await refreshStaleSeriesSummaries()
  const own = await fetchSummaries(reader)
  expect(own.series.map(({ uuid, copies }) => ({ uuid, copies }))).toEqual([
    { uuid: shared.uuid, copies: { [ownCopy]: 3 } },
  ])
  const theirs = await fetchSummaries(other)
  expect(theirs.series).toHaveLength(2)
  expect(
    theirs.series.find(({ uuid }) => uuid === shared.uuid)?.copies,
  ).toEqual({
    [otherCopy]: 3,
  })

  // Changing the provider cannot affect stored reads or trigger a second check today.
  const universe = fakeUniverse()
  setCatalogForTests(new FakeCatalog({ ...universe, works: [], series: [] }))
  await refreshStaleSeriesSummaries()
  expect(await fetchSummaries(reader)).toEqual(own)

  const [summary] = own.series
  if (!summary) throw new Error("Expected a stored summary")
  await refreshStaleSeriesSummaries(Date.parse(summary.checkedAt) + 86_400_000)
  expect((await fetchSummaries(reader)).series[0]).toMatchObject({
    uuid: shared.uuid,
    status: "not_found",
    books: [],
    copies: {},
  })
})
