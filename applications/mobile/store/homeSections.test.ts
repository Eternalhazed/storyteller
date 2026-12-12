import assert from "node:assert/strict"
import { test } from "vitest"

import { type UUID } from "@/uuid"

import { type HomeBook, buildHomeSections, resolveOrder } from "./homeSections"

const DAY = 24 * 60 * 60 * 1000
const now = Date.UTC(2026, 10, 23)

let next = 0
function book(
  overrides: Partial<HomeBook> & {
    progress?: number
    openedDaysAgo?: number
  } = {},
): HomeBook {
  const { progress, openedDaysAgo, ...rest } = overrides
  next += 1
  return {
    uuid: `00000000-0000-0000-0000-${String(next).padStart(12, "0")}` as UUID,
    title: `Book ${next}`,
    createdAt: new Date(now - next * DAY).toISOString(),
    status: { name: "To read" },
    position:
      progress === undefined
        ? null
        : {
            timestamp: now - (openedDaysAgo ?? 0) * DAY,
            locator: { locations: { totalProgression: progress } },
          },
    series: [],
    collections: [],
    ...rest,
  }
}

const defaults = {
  now,
  continueBookUuid: null,
  shortlist: [],
  seriesNext: [],
  seriesStarts: [],
  shelves: [],
  collections: [],
  order: [
    "continue",
    "jumpBackIn",
    "shortlist",
    "nextInSeries",
    "nearlyDone",
    "startSeries",
    "toRead",
    "recentlyAdded",
    "magazines",
    "collections",
    "paused",
  ],
  hidden: [],
  dedupe: true,
}

function section(
  sections: ReturnType<typeof buildHomeSections<HomeBook>>,
  id: string,
) {
  return (
    sections
      .find((s) => s.id === id)
      ?.items.map((item) =>
        "book" in item
          ? item.book.title
          : "catalog" in item
            ? item.catalog.work.title
            : item.seriesName,
      ) ?? []
  )
}

test("keeps shortlisted books even when earlier sections already show them", () => {
  const current = book({
    status: { name: "Reading" },
    progress: 0.4,
    openedDaysAgo: 0,
  })
  const other = book({
    status: { name: "Reading" },
    progress: 0.2,
    openedDaysAgo: 3,
  })
  const flagged = book()
  const sections = buildHomeSections({
    ...defaults,
    books: [current, other, flagged],
    continueBookUuid: current.uuid,
    shortlist: [other.uuid, current.uuid, flagged.uuid],
  })
  assert.deepEqual(section(sections, "continue"), [current.title])
  assert.deepEqual(section(sections, "jumpBackIn"), [other.title])
  assert.deepEqual(section(sections, "shortlist"), [
    other.title,
    current.title,
    flagged.title,
  ])
  assert.deepEqual(section(sections, "recentlyAdded"), [])
})

test("Also reading shows recently opened books; older ones are set aside", () => {
  const recent = book({
    status: { name: "Reading" },
    progress: 0.1,
    openedDaysAgo: 13,
  })
  const stale = book({
    status: { name: "Reading" },
    progress: 0.3,
    openedDaysAgo: 90,
  })
  const sections = buildHomeSections({ ...defaults, books: [recent, stale] })
  assert.deepEqual(section(sections, "jumpBackIn"), [recent.title])
  assert.deepEqual(section(sections, "paused"), [stale.title])
})

test("nearly done lists half-read books left alone for a while, furthest first", () => {
  const far = book({
    status: { name: "Reading" },
    progress: 0.86,
    openedDaysAgo: 70,
  })
  const half = book({
    status: { name: "Reading" },
    progress: 0.55,
    openedDaysAgo: 20,
  })
  const fresh = book({
    status: { name: "Reading" },
    progress: 0.9,
    openedDaysAgo: 2,
  })
  const sections = buildHomeSections({ ...defaults, books: [half, far, fresh] })
  assert.deepEqual(section(sections, "nearlyDone"), [far.title, half.title])
  const item = sections.find((s) => s.id === "nearlyDone")?.items[0]
  assert.ok(item && "book" in item)
  assert.equal(item.reason, "86% · last opened 2 months ago")
})

test("to read leaves series books to the series sections", () => {
  const standalone = book()
  const inSeries = book({ series: [{ uuid: "s", position: 7 }] })
  const sections = buildHomeSections({
    ...defaults,
    books: [standalone, inSeries],
  })
  assert.deepEqual(section(sections, "toRead"), [standalone.title])
})

test("saved orders can still mention the removed New read-alongs section", () => {
  const sections = buildHomeSections({
    ...defaults,
    books: [],
    order: ["continue", "newReadalouds", "shortlist"],
    hidden: ["newReadalouds"],
  })
  assert.deepEqual(
    sections.slice(0, 2).map(({ id }) => id),
    ["continue", "shortlist"],
  )
  assert.ok(!sections.some(({ id }) => id === "newReadalouds"))
})

test("magazines stay off the reading sections and get their own row", () => {
  const magazines = { uuid: "m", name: "Magazines" }
  const issue = book({
    collections: [magazines],
    status: { name: "Reading" },
    progress: 0.3,
  })
  const sections = buildHomeSections({
    ...defaults,
    books: [issue],
    collections: [magazines],
  })
  assert.deepEqual(section(sections, "jumpBackIn"), [])
  assert.deepEqual(section(sections, "recentlyAdded"), [])
  assert.deepEqual(section(sections, "collection:m"), [issue.title])
})

test("hidden sections are left out and collections are hidden unless enabled", () => {
  const mine = { uuid: "c", name: "My books" }
  const owned = book({ collections: [mine] })
  const sections = buildHomeSections({
    ...defaults,
    books: [owned],
    collections: [mine],
    hidden: ["collections", "recentlyAdded"],
  })
  assert.equal(
    sections.some((s) => s.id === "collection:c"),
    false,
  )
  assert.equal(
    sections.some((s) => s.id === "recentlyAdded"),
    false,
  )
})

test("a shelf made on the web lands before To read until the reader moves it", () => {
  assert.deepEqual(
    resolveOrder(
      ["continue", "toRead", "recentlyAdded"],
      ["continue", "toRead", "recentlyAdded", "shelf:x"],
    ),
    ["continue", "shelf:x", "toRead", "recentlyAdded"],
  )
  assert.deepEqual(
    resolveOrder(["recentlyAdded", "gone"], ["continue", "recentlyAdded"]),
    ["recentlyAdded", "continue"],
  )
})

test("For you follows Next in your series in saved orders unless moved", () => {
  const available = ["continue", "nextInSeries", "forYou", "toRead"]
  assert.deepEqual(
    resolveOrder(["toRead", "nextInSeries", "continue"], available),
    ["toRead", "nextInSeries", "forYou", "continue"],
  )
  assert.deepEqual(
    resolveOrder(["forYou", "nextInSeries", "toRead", "continue"], available),
    ["forYou", "nextInSeries", "toRead", "continue"],
  )
  assert.deepEqual(resolveOrder([], available), available)
  assert.deepEqual(resolveOrder(["continue", "toRead"], available), [
    "continue",
    "toRead",
    "nextInSeries",
    "forYou",
  ])
})

test("finished books never appear in the Shortlist or Next in your series", () => {
  const done = book({ status: { name: "Read" } })
  const sections = buildHomeSections({
    ...defaults,
    books: [done],
    shortlist: [done.uuid],
    seriesNext: [{ bookUuid: done.uuid, reason: "next" }],
  })
  assert.deepEqual(section(sections, "shortlist"), [])
  assert.deepEqual(section(sections, "nextInSeries"), [])
})

test("a missing catalog next remains in Home next to other series' owned picks", () => {
  const alreadyShown = book({ progress: 0.4, openedDaysAgo: 1 })
  const ownedNext = book()
  const catalogNext = {
    serverUuid: alreadyShown.uuid,
    seriesUuid: ownedNext.uuid,
    released: true,
    releasedCount: 5,
    catalog: {
      position: 3,
      coverUrl: null,
      releaseDate: null,
      released: true,
      work: {
        title: "Missing volume",
        authors: ["A. Writer"],
        series: { name: "Catalog Series", position: 3 },
        language: "en",
        ids: { catalog: "fixture-3" },
      },
    },
  }
  const sections = buildHomeSections({
    ...defaults,
    books: [alreadyShown, ownedNext],
    seriesNext: [
      catalogNext,
      { bookUuid: alreadyShown.uuid, reason: "already in Jump back in" },
      { bookUuid: ownedNext.uuid, reason: "next in another series" },
    ],
  })
  assert.deepEqual(section(sections, "nextInSeries"), [
    "Missing volume",
    ownedNext.title,
  ])
})

test("a reordered preview claims only rendered books; hidden Continue does not claim", () => {
  const books = Array.from({ length: 27 }, () =>
    book({
      status: { name: "Reading" },
      progress: 0.1,
      openedDaysAgo: 1,
    }),
  )
  const current = books[25]!
  const other = books[26]!
  const input = {
    ...defaults,
    books,
    continueBookUuid: current.uuid,
    previewSize: 25,
    order: ["recentlyAdded", "continue", "nearlyDone", "jumpBackIn"],
  }
  const shown = buildHomeSections(input)
  assert.deepEqual(section(shown, "continue"), [current.title])
  assert.deepEqual(section(shown, "jumpBackIn"), [other.title])
  assert.equal(shown.find(({ id }) => id === "recentlyAdded")?.total, 27)
  const hidden = buildHomeSections({ ...input, hidden: ["continue"] })
  assert.deepEqual(section(hidden, "jumpBackIn"), [current.title, other.title])
})

test("pinned books precede recent opens, while set-aside books can be restored", () => {
  const active = book({ progress: 0.2, openedDaysAgo: 1 })
  const pinned = book({ progress: 0.2, openedDaysAgo: 200 })
  const paused = book({ progress: 0.2, openedDaysAgo: 2 })
  const restored = book({ progress: 0.2, openedDaysAgo: 90 })
  const sections = buildHomeSections({
    ...defaults,
    books: [active, pinned, restored, paused],
    personalization: new Map([
      [pinned.uuid, { pinnedAt: now }],
      [paused.uuid, { disposition: "paused" }],
      [restored.uuid, { disposition: "restored", restoredAt: now }],
    ]),
  })
  assert.deepEqual(section(sections, "jumpBackIn"), [
    pinned.title,
    restored.title,
    active.title,
  ])
  assert.deepEqual(section(sections, "paused"), [paused.title])
})

test("a saved Library view stays intact despite earlier sections and links to its filter", () => {
  const first = book({ progress: 0.2, openedDaysAgo: 1 })
  const second = book()
  const [saved] = buildHomeSections({
    ...defaults,
    books: [first, second],
    continueBookUuid: first.uuid,
    libraryShelves: [
      { id: "local:sample", title: "My filter", books: [second, first] },
    ],
    order: ["local:sample", "continue"],
    previewSize: 1,
  })
  assert.deepEqual(
    saved?.items.map((item) => "book" in item && item.book.title),
    [second.title],
  )
  assert.equal(saved?.total, 2)
  assert.deepEqual(saved?.viewAll, {
    pathname: "/library",
    params: { shelf: "local:sample" },
  })
})
