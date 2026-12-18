import { expect, test } from "vitest"

import { buildContents, currentContentsIndex } from "./contents"

const spine = (...names: string[]) =>
  names.map((href) => ({ href, type: "application/xhtml+xml" }))

test("healthy nested publisher links win and the preview begins before chapter one", () => {
  const { entries, beginning, sparse } = buildContents({
    readingOrder: spine("cover.xhtml", "part.xhtml", "end.xhtml"),
    toc: [
      {
        title: "Part one",
        href: "part.xhtml",
        children: [{ title: "A different title", href: "part.xhtml#first" }],
      },
      { title: "Afterword", href: "end.xhtml" },
    ],
  })
  expect(sparse).toBe(false)
  expect(beginning).toMatchObject({
    href: "cover.xhtml",
    locations: { progression: 0 },
  })
  expect(entries.map((e) => [e.title, e.depth])).toEqual([
    ["Part one", 0],
    ["A different title", 1],
    ["Afterword", 0],
  ])
  expect(
    currentContentsIndex(entries, {
      href: "part.xhtml",
      type: "application/xhtml+xml",
      locations: { fragments: ["first"] },
    }),
  ).toBe(1)
})

test("a lone publisher entry cannot hide headings or front matter in a long spine", () => {
  const sections = Array.from({ length: 98 }, (_, index) => ({
    href: `part${index}.xhtml`,
    headings: index < 18 ? [] : [{ title: `Heading ${index}`, textStart: 0 }],
  }))
  const result = buildContents(
    {
      readingOrder: spine(...sections.map((section) => section.href)),
      toc: [{ title: "Cover", href: "part0.xhtml" }],
    },
    sections,
  )
  expect(result.sparse).toBe(true)
  expect(result.entries).toHaveLength(98)
  expect(result.beginning).toMatchObject({
    href: "part0.xhtml",
    locations: { progression: 0 },
  })
  expect(result.entries[17]!.title).toBe("Section 18")
  expect(result.entries[97]).toMatchObject({
    title: "Heading 97",
    locator: { href: "part97.xhtml", locations: { textStart: 0 } },
  })
})

test("Readium-encoded EPUB 2 fragment links keep the publisher's title and exact target", () => {
  const { entries } = buildContents({
    readingOrder: spine("part%201.xhtml"),
    toc: [{ href: "part%201.xhtml%23two%20words", title: "At Sea" }],
  })
  expect(entries).toMatchObject([
    {
      title: "At Sea",
      locator: {
        href: "part%201.xhtml",
        locations: { fragments: ["two words"] },
      },
    },
  ])
})

test("partial navigation keeps valid anchors in reading order and discards dead targets", () => {
  const { entries } = buildContents(
    {
      readingOrder: spine("book.xhtml"),
      toc: [
        { href: "book.xhtml#two", title: "Published Two" },
        { href: "book.xhtml#absent", title: "Removed" },
        { href: "https://example.com/book.xhtml", title: "Website" },
        { href: "book.xhtml#bad%", title: "Invalid" },
      ],
    },
    [
      {
        href: "book.xhtml",
        anchors: { two: 65 },
        headings: [
          { title: "One", fragment: "one", textStart: 0 },
          { title: "Two", fragment: "two", textStart: 65 },
          { title: "Three", textStart: 170 },
        ],
      },
    ],
  )
  expect(entries.map((e) => e.title)).toEqual(["One", "Published Two", "Three"])
  expect(entries[0]!.locator.locations).toEqual({ fragments: ["one"] })
  expect(entries[2]!.locator.locations).toEqual({ textStart: 170 })
  expect(
    currentContentsIndex(entries, {
      href: "book.xhtml",
      type: "application/xhtml+xml",
      locations: { textStart: 80 },
    }),
  ).toBe(1)
})

test("printed titles require matching later text in order, never a page number or guessed section", () => {
  const { entries } = buildContents(null, [
    {
      href: "toc.xhtml",
      printed: [
        "Contents",
        "Chapter 1: At Sea .... 19",
        "Chapter 2: Return … 51",
        "Landfall ..... 87",
      ],
    },
    {
      href: "preface.xhtml",
      headings: [{ title: "I saw the sea.", textStart: 0, candidate: true }],
    },
    {
      href: "one.xhtml",
      headings: [{ title: "CHAPTER 1", textStart: 0, fragment: "heading" }],
    },
    {
      href: "end.xhtml",
      headings: [{ title: "Landfall", textStart: 10, candidate: true }],
    },
    {
      href: "notes.xhtml",
      headings: [{ title: "Chapter 2", textStart: 0, candidate: true }],
    },
  ])
  expect(entries.map((e) => e.title)).toEqual([
    "Section 1",
    "Section 2",
    "Chapter 1: At Sea",
    "Landfall",
    "Section 5",
  ])
  expect(entries[2]!.locator).toMatchObject({
    href: "one.xhtml",
    locations: { fragments: ["heading"] },
  })
  expect(entries[3]!.locator.locations).toEqual({ textStart: 10 })
})

test("audio requires an exact and unambiguous overlay match, not a parallel array index", () => {
  const { entries, beginning } = buildContents(
    null,
    [
      { href: "broken.xhtml", unavailable: true },
      { href: "a.xhtml", audioHref: "part.m4a", audioStart: 40.5 },
      { href: "b.xhtml", audioHref: "part.m4a", audioStart: 46 },
      { href: "c.xhtml", audioHref: "part.m4a", audioStart: 91 },
      { href: "d.xhtml", audioHref: "other.m4a", audioStart: 40.5 },
      { href: "e.xhtml", audioHref: "other.m4a", audioStart: 0 },
    ],
    {
      readingOrder: [
        { href: "other.m4a", type: "audio/mp4", title: "Landfall" },
      ],
      toc: [
        { href: "part.m4a#t=91", title: "First" },
        { href: "part.m4a%23t=40.5", title: "Crossing" },
        { href: "part.m4a#t=91", title: "Second" },
      ],
    },
  )
  expect(beginning?.href).toBe("a.xhtml")
  expect(entries.map((e) => e.title)).toEqual([
    "Crossing",
    "Section 2",
    "Section 3",
    "Section 4",
    "Landfall",
  ])
})

test("no HTML scan still gives real spine destinations without filenames or whitespace as labels", () => {
  const { entries } = buildContents({
    readingOrder: [
      ...spine("part%201.xhtml"),
      {
        href: "part2.xhtml",
        type: "application/xhtml+xml",
        title: "part2.xhtml",
      },
    ],
    toc: [
      { href: "part 1.xhtml", title: "  " },
      { href: "./part 1.xhtml", title: "First section" },
    ],
  })
  expect(entries.map((e) => [e.title, e.locator.href])).toEqual([
    ["First section", "part%201.xhtml"],
    ["Section 2", "part2.xhtml"],
  ])
})
