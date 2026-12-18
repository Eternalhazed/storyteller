import { randomUUID } from "node:crypto"
import { beforeEach, expect, test, vi } from "vitest"

import { addAntique, canRegenerate } from "@/components/bookMap"

import {
  creatingAntique,
  inspectEnhancement,
  saveAntiqueMap,
  subscribeAntiques,
  type MapPreference,
} from "./antiqueMap"

const fixture = vi.hoisted(() => ({
  info: vi.fn(),
  fetch: vi.fn(),
  session: vi.fn(),
  files: new Set<string>(),
}))
vi.mock("expo-file-system/legacy", () => ({ getInfoAsync: fixture.info }))
vi.mock("expo/fetch", () => ({ fetch: fixture.fetch }))
vi.mock("@/auth/serverSession", () => ({ readServerSession: fixture.session }))
vi.mock("@/uuid", () => ({ randomUUID: () => randomUUID() }))
vi.mock("./files", () => ({ getLocalMapDirectoryUrl: () => "maps/" }))
vi.mock("expo-file-system", () => ({
  File: class {
    uri: string
    size = 4
    parentDirectory = { create: vi.fn() }
    constructor(...parts: string[]) {
      this.uri = parts.join("")
    }
    get exists() {
      return fixture.files.has(this.uri)
    }
    async arrayBuffer() {
      return new ArrayBuffer(this.size)
    }
    write() {
      fixture.files.add(this.uri)
    }
    delete() {
      fixture.files.delete(this.uri)
    }
  },
}))

const book = "00000000-0000-0000-0000-000000000001"
const account = {
  uuid: "00000000-0000-0000-0000-000000000002",
  username: "reader",
  baseUrl: "https://books.example",
} as const
const uri = "enhanced.jpg"
const key = "reader:map:enhanced"
const jpeg = () =>
  new Response(new Uint8Array([255, 216, 255, 217]), {
    headers: { "content-type": "image/jpeg" },
  })

beforeEach(() => {
  vi.resetAllMocks()
  fixture.files.clear()
  fixture.files.add(uri)
  fixture.session.mockResolvedValue({ server: account, token: "token" })
  fixture.fetch.mockImplementation(jpeg)
})

test("remounting mid-request shares the pending state until history is saved", async () => {
  const response = Promise.withResolvers<Response>()
  fixture.fetch.mockReturnValueOnce(response.promise)
  const previous: MapPreference = { edition: "Antique", file: randomUUID() }
  let saved = previous
  const start = () =>
    saveAntiqueMap(key, book, account, uri, async (file) => {
      saved = addAntique(saved, previous, { file, source: "enhanced" })
      return true
    })
  const leave = subscribeAntiques(vi.fn())
  const first = start()
  leave()
  const state: boolean[] = []
  const close = subscribeAntiques(() => state.push(creatingAntique(key)))
  try {
    expect(creatingAntique(key)).toBe(true)
    expect(creatingAntique("reader:other-map:enhanced")).toBe(false)
    expect(creatingAntique("other-reader:map:enhanced")).toBe(false)
    await start()
  } finally {
    response.resolve(jpeg())
    await first
    close()
  }
  expect(state).toEqual([false])
  expect(fixture.fetch).toHaveBeenCalledTimes(1)
  expect(fixture.files).toEqual(new Set([uri, `maps/${saved.file}.jpg`]))
  expect(saved.antiques).toEqual([
    { file: previous.file },
    { file: saved.file, source: "enhanced" },
  ])
})

test("failed or redundant history writes leave no extra JPEG and allow retry", async () => {
  await expect(
    saveAntiqueMap(key, book, account, uri, async () => {
      throw new Error("Disk full")
    }),
  ).rejects.toThrow("Disk full")
  expect(creatingAntique(key)).toBe(false)
  expect(fixture.files).toEqual(new Set([uri]))
  await saveAntiqueMap(key, book, account, uri, async () => false)
  expect(fixture.files).toEqual(new Set([uri]))
  expect(fixture.fetch).toHaveBeenCalledTimes(2)
})

test("changing readers during download never publishes the result", async () => {
  fixture.session
    .mockResolvedValueOnce({ server: account, token: "token" })
    .mockResolvedValueOnce({
      server: { ...account, username: "someone else" },
      token: "other-token",
    })
  const remember = vi.fn()
  await expect(
    saveAntiqueMap(key, book, account, uri, remember),
  ).rejects.toThrow("signed-in reader changed")
  expect(remember).not.toHaveBeenCalled()
  expect(fixture.files).toEqual(new Set([uri]))
  expect(creatingAntique(key)).toBe(false)
})

test("inspection errors explain why Enhanced cannot be used and retry restores regeneration", async () => {
  const existing = [{ file: randomUUID(), source: "original" }]
  fixture.info
    .mockRejectedValueOnce(new Error("Metadata unavailable"))
    .mockResolvedValueOnce({ exists: true, size: 4, md5: "enhanced" })
  expect(await inspectEnhancement(uri)).toMatchObject({
    error: expect.stringContaining("Enhanced"),
  })
  const retry = await inspectEnhancement(uri)
  if ("error" in retry) throw new Error(retry.error)
  expect(canRegenerate(existing, retry.fingerprint)).toBe(true)
  expect(fixture.fetch).not.toHaveBeenCalled()
})
