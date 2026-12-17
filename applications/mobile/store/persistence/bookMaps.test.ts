import { randomUUID } from "node:crypto"
import * as fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { readLocalBookMaps, refreshLocalBookMaps } from "./bookMaps"
import {
  getLocalMapDirectoryUrl,
  getLocalServerMapsDirectoryUrl,
} from "./files"

const fixture = vi.hoisted(() => ({
  directory: "",
  getBook: vi.fn(),
  fetch: vi.fn(),
  download: vi.fn(),
  move: vi.fn(),
}))
vi.mock("@/database/books", () => ({ getBook: fixture.getBook }))
vi.mock("@/auth/serverSession", () => ({
  readServerSession: () => ({
    server: { baseUrl: "https://books.example", username: "reader" },
    token: "token",
  }),
}))
vi.mock("@/uuid", () => ({ randomUUID: () => randomUUID() }))
vi.mock("@/modules/readium", () => ({}))
vi.mock("react-native", () => ({ Platform: { OS: "android" } }))
vi.mock("expo-file-system", () => ({}))
vi.mock("expo-file-system/legacy", () => ({
  get documentDirectory() {
    return fixture.directory
  },
  makeDirectoryAsync: (uri: string) =>
    fs.mkdir(new URL(uri), { recursive: true }),
  readAsStringAsync: (uri: string) => fs.readFile(new URL(uri), "utf8"),
  writeAsStringAsync: (uri: string, data: string) =>
    fs.writeFile(new URL(uri), data),
  readDirectoryAsync: (uri: string) => fs.readdir(new URL(uri)),
  deleteAsync: (uri: string) =>
    fs.rm(new URL(uri), { force: true, recursive: true }),
  getInfoAsync: async (uri: string) => ({
    exists: true,
    size: (await fs.stat(new URL(uri))).size,
  }),
  downloadAsync: fixture.download,
  moveAsync: fixture.move,
}))

const id = "00000000-0000-0000-0000-000000000001"
const url = `https://books.example/api/v2/books/${id}/maps`
const book = {
  serverUuid: "library",
  readerUsername: "reader",
  ebook: { downloadStatus: "DOWNLOADED" },
}
const map = {
  id: "1",
  title: "Islands",
  width: 320,
  height: 200,
  original: "1-original.png",
  enhanced: "1-enhanced.jpg",
}
const manifest = { schemaVersion: 1, generator: { version: 1 }, maps: [map] }
const headers = { Authorization: "Bearer token" }
function respond(data: unknown, etag = '"first"') {
  fixture.fetch.mockResolvedValueOnce(
    Response.json(data, { headers: { ETag: etag } }),
  )
}

beforeEach(async () => {
  fixture.directory =
    pathToFileURL(await fs.mkdtemp(join(tmpdir(), "book-maps-"))).href + "/"
  vi.resetAllMocks()
  vi.stubGlobal("fetch", fixture.fetch)
  fixture.getBook.mockResolvedValue(book)
  fixture.download.mockImplementation(async (image: string, uri: string) => {
    await fs.writeFile(new URL(uri), image)
    return { status: 200 }
  })
  fixture.move.mockImplementation(
    ({ from, to }: { from: string; to: string }) =>
      fs.rename(new URL(from), new URL(to)),
  )
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await fs.rm(new URL(fixture.directory), { force: true, recursive: true })
})

async function seed() {
  respond(manifest)
  expect(await refreshLocalBookMaps(id)).toBe(true)
  const maps = await readLocalBookMaps(id)
  expect(maps).toEqual([
    {
      id: "1",
      title: map.title,
      width: 320,
      height: 200,
      uri: expect.stringMatching(/\/1-original\.png$/u),
      enhancedUri: expect.stringMatching(/\/1-enhanced\.jpg$/u),
    },
  ])
  return maps
}

test("images and manifest are complete before the pointer flips, then only stale server files are removed", async () => {
  const before = await seed()
  expect(fixture.download).toHaveBeenCalledWith(
    `${url}/${map.original}`,
    before[0]!.uri,
    { headers },
  )
  expect(fixture.download).toHaveBeenCalledWith(
    `${url}/${map.enhanced}`,
    before[0]!.enhancedUri,
    { headers },
  )
  const antique = new URL(`${getLocalMapDirectoryUrl(id)}saved.jpg`)
  await fs.writeFile(antique, "saved")
  const replacement = {
    ...manifest,
    maps: [{ ...map, title: "New", enhanced: null }],
  }
  respond(replacement, '"second"')
  const atCommit = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  fixture.move.mockImplementationOnce(
    async ({ from, to }: { from: string; to: string }) => {
      atCommit.resolve()
      await resume.promise
      await fs.rename(new URL(from), new URL(to))
    },
  )
  const pending = refreshLocalBookMaps(id)
  await atCommit.promise
  try {
    expect(await readLocalBookMaps(id)).toEqual(before)
    const next = new URL(fixture.download.mock.calls.at(-1)![1] as string)
    expect(await fs.readFile(next, "utf8")).toBe(`${url}/${map.original}`)
    expect(
      JSON.parse(await fs.readFile(new URL("maps.json", next), "utf8")),
    ).toEqual(replacement)
    expect(await refreshLocalBookMaps(id)).toBe(false)
  } finally {
    resume.resolve()
  }
  expect(await pending).toBe(true)
  expect(await readLocalBookMaps(id)).toMatchObject([
    { title: "New", enhancedUri: null },
  ])
  await expect(fs.stat(new URL(before[0]!.uri))).rejects.toMatchObject({
    code: "ENOENT",
  })
  await expect(fs.stat(new URL(before[0]!.enhancedUri!))).rejects.toMatchObject(
    { code: "ENOENT" },
  )
  expect(await fs.readFile(antique, "utf8")).toBe("saved")
})

test("304, 404 and network failures keep the offline copy and conditional ETag", async () => {
  const before = await seed()
  fixture.fetch
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockRejectedValueOnce(new Error("Offline"))
  for (let i = 0; i < 3; i++) {
    expect(await refreshLocalBookMaps(id)).toBe(false)
    expect(fixture.fetch).toHaveBeenLastCalledWith(url, {
      credentials: "omit",
      headers: { ...headers, "If-None-Match": '"first"' },
    })
    expect(await readLocalBookMaps(id)).toEqual(before)
  }
  expect(fixture.download).toHaveBeenCalledTimes(2)
})

test("unsafe names and malformed manifests are rejected before downloading even the first file", async () => {
  const before = await seed()
  fixture.download.mockClear()
  for (const invalid of [
    null,
    {},
    { ...manifest, schemaVersion: "1" },
    { ...manifest, generator: {} },
    { ...manifest, maps: {} },
    ...[
      { original: "../1-original.png" },
      { original: "1-original.png?token" },
      { original: "2-original.png" },
      { enhanced: "../1-enhanced.jpg" },
      { enhanced: "1-enhanced.png" },
      { height: 0 },
      { width: 1.5 },
      { width: 4096, height: 4096 },
      { title: "" },
      { id: "2" },
    ].map((change) => ({ ...manifest, maps: [{ ...map, ...change }] })),
    {
      ...manifest,
      maps: Array.from({ length: 65 }, (_, i) => ({
        ...map,
        id: String(i + 1),
        original: `${i + 1}-original.png`,
        enhanced: null,
      })),
    },
  ]) {
    respond(invalid)
    expect(await refreshLocalBookMaps(id)).toBe(false)
  }
  expect(fixture.download).not.toHaveBeenCalled()
  expect(await readLocalBookMaps(id)).toEqual(before)
})

test("unknown schemas remember their ETag without fetching images; a supported empty result replaces old maps", async () => {
  await seed()
  fixture.download.mockClear()
  respond({ schemaVersion: 2, maps: [{ original: "../file" }] }, '"future"')
  expect(await refreshLocalBookMaps(id)).toBe(true)
  expect(await readLocalBookMaps(id)).toEqual([])
  respond({ ...manifest, maps: [] }, '"empty"')
  expect(await refreshLocalBookMaps(id)).toBe(true)
  expect(fixture.fetch).toHaveBeenLastCalledWith(
    url,
    expect.objectContaining({
      headers: { ...headers, "If-None-Match": '"future"' },
    }),
  )
  expect(await readLocalBookMaps(id)).toEqual([])
  expect(fixture.download).not.toHaveBeenCalled()
})

test("missing images hide the entire set and trigger unconditional repair; unsafe local metadata cannot escape the cache", async () => {
  const before = await seed()
  await fs.unlink(new URL(before[0]!.enhancedUri!))
  expect(await readLocalBookMaps(id)).toEqual([])
  await seed()
  expect(fixture.fetch).toHaveBeenLastCalledWith(url, {
    credentials: "omit",
    headers,
  })
  const pointer = new URL(
    getLocalServerMapsDirectoryUrl(id) + "maps.metadata.json",
  )
  const metadata = JSON.parse(await fs.readFile(pointer, "utf8")) as {
    directory: string
  }
  await fs.writeFile(
    pointer,
    JSON.stringify({
      ...metadata,
      directory: `../server/${metadata.directory}`,
    }),
  )
  expect(await readLocalBookMaps(id)).toEqual([])
})

test("partial image downloads and failed metadata commits preserve the old generation and clean up staging", async () => {
  const before = await seed()
  const root = new URL(getLocalServerMapsDirectoryUrl(id))
  const files = await fs.readdir(root)
  respond(manifest, '"partial"')
  fixture.download
    .mockImplementationOnce(async (_url: string, uri: string) => {
      await fs.writeFile(new URL(uri), "replacement")
      return { status: 200 }
    })
    .mockResolvedValueOnce({ status: 404 })
  expect(await refreshLocalBookMaps(id)).toBe(false)
  respond(manifest, '"uncommitted"')
  fixture.move.mockRejectedValueOnce(new Error("Disk full"))
  expect(await refreshLocalBookMaps(id)).toBe(false)
  expect(await fs.readdir(root)).toEqual(files)
  expect(await readLocalBookMaps(id)).toEqual(before)
  expect(await fs.readFile(new URL(before[0]!.uri), "utf8")).toBe(
    `${url}/${map.original}`,
  )
})

test("device-only books never contact the server, and removing a download before commit cannot resurrect maps", async () => {
  fixture.getBook.mockResolvedValueOnce({ ...book, serverUuid: null })
  expect(await refreshLocalBookMaps(id)).toBe(false)
  expect(fixture.fetch).not.toHaveBeenCalled()
  respond(manifest)
  fixture.getBook
    .mockResolvedValueOnce(book)
    .mockResolvedValueOnce({ ...book, ebook: null })
  expect(await refreshLocalBookMaps(id)).toBe(false)
  expect(fixture.download).toHaveBeenCalledTimes(2)
  expect(await fs.readdir(new URL(getLocalServerMapsDirectoryUrl(id)))).toEqual(
    [],
  )
})
