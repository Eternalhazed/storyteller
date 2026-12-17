import assert from "node:assert/strict"
import { test } from "vitest"

import {
  XRAY_SCHEMA_VERSION,
  type Xray,
  viewXray,
} from "@storyteller/xray/view"

import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"

import { canUseXray, getXraySnapshot } from "./xrayBoundary"

const xray: Xray = {
  schemaVersion: XRAY_SCHEMA_VERSION,
  generator: { version: 1, model: "test" },
  source: { sha256: "test" },
  chapters: [
    {
      id: "chapter-1",
      href: "EPUB/text/chapter%201.xhtml",
      start: 0,
      lengths: [600, 600, 600, 600, 600, 600],
    },
    {
      id: "chapter-2",
      href: "EPUB/text/chapter2.xhtml",
      start: 6,
      lengths: [600, 600, 600, 600],
    },
  ],
  segments: [{ start: 6, end: 10, summary: null }],
  entities: [
    {
      id: 0,
      type: "character",
      names: [{ at: 8, text: "The stranger" }],
      aliases: [{ at: 8, text: "The stranger" }],
      descriptions: [{ at: 9, text: "A late arrival." }],
      facts: [{ at: 9, sentence: 8, text: "Arrives near the end." }],
      mentions: [[8, 0]],
    },
  ],
  sentences: { 8: "The stranger arrived after dark." },
}

const firstChapter = "EPUB/text/chapter 1.xhtml"
const secondChapter = "EPUB/text/chapter2.xhtml"

function locator(
  href: string,
  locations: NonNullable<ReadiumLocator["locations"]>,
): ReadiumLocator {
  return { href, type: "application/xhtml+xml", locations }
}

const early = locator(firstChapter, {
  textStart: 600,
  textEnd: 1800,
  textLength: 3600,
  progression: 0.99,
})
const later = locator(secondChapter, {
  textStart: 1200,
  textEnd: 2400,
  textLength: 2400,
  fragments: ["chapter-2-s2"],
})

test("a snapshot stays on the measured page until the next opening", () => {
  const page = getXraySnapshot({ xray, locator: early, mode: "text" })!
  const next = getXraySnapshot({ xray, locator: later, mode: "text" })!
  assert.equal(page.start, 1)
  assert.equal(page.boundary, 2)
  assert.deepEqual(viewXray(xray, page.boundary), [])
  assert.equal(next.start, 8)
  assert.equal(next.boundary, 9)
  const entity = viewXray(xray, next.boundary)[0]!
  assert.equal(entity.description, "A late arrival.")
  assert.equal(entity.facts[0]?.text, xray.sentences[8])
})

test("partial final sentences never expose the rest of a quote, description or fact", () => {
  for (const [textEnd, boundary] of [
    [1799, 7],
    [1800, 8],
    [1801, 8],
    [2399, 8],
  ] as const) {
    const page = getXraySnapshot({
      xray,
      locator: locator(secondChapter, { ...later.locations, textEnd }),
      mode: "text",
    })!
    assert.equal(page.boundary, boundary)
    const visible = viewXray(xray, page.boundary)
    if (boundary === 7) assert.deepEqual(visible, [])
    else {
      assert.equal(visible[0]?.description, null)
      assert.deepEqual(visible[0]?.facts, [])
    }
  }
})

test("a preview cannot import a later return position or establish future knowledge", () => {
  for (const [current, previewAnchor] of [
    [early, later],
    [later, early],
  ] as const) {
    const page = getXraySnapshot({
      xray,
      locator: current,
      mode: "text",
      previewAnchor,
      selectionBoundary: 9,
    })!
    assert.equal(page.boundary, 2)
    assert.equal(page.chapterIndex, current === early ? 0 : 1)
    assert.deepEqual(viewXray(xray, page.boundary), [])
  }
  assert.equal(
    getXraySnapshot({
      xray,
      locator: later,
      mode: "text",
      previewAnchor: locator("unknown.xhtml", { progression: 0.99 }),
    }),
    null,
  )
  assert.equal(
    getXraySnapshot({
      xray,
      locator: later,
      mode: "text",
      selectionBoundary: 8,
    })?.boundary,
    8,
  )
})

test("a missing, malformed or unresolvable viewport cannot borrow another location", () => {
  for (const current of [
    null,
    undefined,
    locator("unknown.xhtml", { fragments: ["chapter-2-s3"] }),
    locator("", { progression: 1 }),
    ...[0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1200, 1200.5, 2401].map(
      (textEnd) => locator(secondChapter, { ...later.locations, textEnd }),
    ),
  ]) {
    assert.equal(
      getXraySnapshot({ xray, locator: current, mode: "text" }),
      null,
    )
  }
})

test("nonmatching edition lengths use only an exact same-resource sentence, never progression", () => {
  const href = "http://reader.local/EPUB/text/chapter%201.xhtml#heading"
  const locations = { ...early.locations, textLength: 3900 }
  for (const fragments of [["chapter-1-s1"], ["heading", "#chapter-1-s1-w5"]]) {
    const page = getXraySnapshot({
      xray,
      locator: locator(href, { ...locations, fragments }),
      mode: "text",
    })!
    assert.equal(page.start, 1)
    assert.equal(page.boundary, 1)
  }
  for (const unmeasured of [
    locations,
    { progression: 0.99 },
    { fragments: ["chapter-2-s3"] },
    { fragments: ["chapter-1-s100"] },
    { textStart: 3400, searchMatchLength: 200 },
  ]) {
    const page = getXraySnapshot({
      xray,
      locator: locator(href, unmeasured),
      mode: "text",
    })!
    assert.equal(page.boundary, -1)
  }
  assert.equal(
    getXraySnapshot({
      xray,
      locator: locator(secondChapter, { progression: 1 }),
      mode: "text",
    })?.boundary,
    5,
  )
})

test("listening uses the spoken sentence, never page bottom or layout progression", () => {
  assert.equal(
    getXraySnapshot({ xray, locator: later, mode: "audio" })?.boundary,
    8,
  )
  for (const current of [
    locator(firstChapter, { fragments: ["chapter-2-s1"] }),
    locator(secondChapter, { progression: 0.5 }),
    locator("Audio/track01.mp3", { fragments: ["t=12.5"], progression: 0.5 }),
  ]) {
    assert.equal(
      getXraySnapshot({ xray, locator: current, mode: "audio" }),
      null,
    )
  }
})

test("standalone audio and missing or empty indexes have no X-Ray controls", () => {
  assert.equal(canUseXray({ xray, format: "readaloud", mode: "audio" }), true)
  assert.equal(canUseXray({ xray, format: "audiobook", mode: "audio" }), false)
  assert.equal(canUseXray({ xray, format: "ebook", mode: "text" }), true)
  for (const empty of [null, { ...xray, entities: [] }]) {
    for (const mode of ["audio", "text"] as const) {
      assert.equal(
        canUseXray({ xray: empty, format: "readaloud", mode }),
        false,
      )
    }
  }
})
