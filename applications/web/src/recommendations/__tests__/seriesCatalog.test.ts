import { randomUUID } from "node:crypto"

import { NextRequest } from "next/server"
import { afterEach, beforeEach, expect, it } from "vitest"

import { type TestDbContext, setupTestDb } from "@/__tests__/harness/testDb"
import { GET } from "@/app/api/v2/series/[uuid]/catalog/route"
import { setCatalogForTests } from "@/catalog"
import { type SeriesCatalogResult } from "@/catalog/seriesListing"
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

async function fetchListing(seriesUuid: UUID, userId?: UUID) {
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
  const response = await GET(
    new NextRequest(`http://localhost/api/v2/series/${seriesUuid}/catalog`, {
      headers,
    }),
    { params: Promise.resolve({ uuid: seriesUuid }) },
  )
  if (!response) throw new Error("Expected a response from the series catalog")
  return response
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
  const response = await fetchListing(series.uuid, reader)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    status: "not_found",
    name: "Unlisted Series",
  })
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
