import assert from "node:assert/strict"
import { test } from "vitest"

import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"

import { measureXrayPage, registerXrayReader } from "./xrayReader"

const bookUuid = "00000000-0000-0000-0000-000000000001"
const format = "readaloud"
const locator: ReadiumLocator = {
  href: "chapter.xhtml",
  type: "application/xhtml+xml",
  locations: { textStart: 0, textEnd: 500, textLength: 2000 },
}

test("a page measurement from an old reader cannot unlock the next opening", async () => {
  const old = registerXrayReader({
    bookUuid,
    format,
    ref: {
      current: {
        getBookmarkPage: async () => ({ locator, activeBookmarkIds: [] }),
      },
    },
  })
  const pending = measureXrayPage(bookUuid, format)
  const next = {
    ...locator,
    locations: { textStart: 500, textEnd: 1000, textLength: 2000 },
  }
  const close = registerXrayReader({
    bookUuid,
    format,
    ref: {
      current: {
        getBookmarkPage: async () => ({ locator: next, activeBookmarkIds: [] }),
      },
    },
  })
  old()
  try {
    assert.equal(await pending, null)
    assert.equal(await measureXrayPage(bookUuid, "ebook"), null)
    assert.equal(
      await measureXrayPage("00000000-0000-0000-0000-000000000002", format),
      null,
    )
    assert.equal(await measureXrayPage(bookUuid, format), next)
  } finally {
    close()
  }
  assert.equal(await measureXrayPage(bookUuid, format), null)
})

test("a rejected native measurement never reuses a preceding page", async () => {
  let mounted = true
  const close = registerXrayReader({
    bookUuid,
    format,
    ref: {
      current: {
        getBookmarkPage: async () => {
          if (!mounted) throw new Error("view detached")
          return { locator, activeBookmarkIds: [] }
        },
      },
    },
  })
  try {
    assert.equal(await measureXrayPage(bookUuid, format), locator)
    mounted = false
    assert.equal(await measureXrayPage(bookUuid, format), null)
  } finally {
    close()
  }
})
