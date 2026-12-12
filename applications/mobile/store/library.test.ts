import { expect, test } from "vitest"

import type { BookWithRelations } from "@/database/books"
import type { UUID } from "@/uuid"

import {
  initialFilter,
  libraryBooks,
  type LibraryIndex,
  searchLibrary,
} from "./library"

const first = "00000000-0000-4000-8000-000000000001" as UUID
const second = "00000000-0000-4000-8000-000000000002" as UUID
const book = {
  uuid: first,
  title: "Cloud’s Edge",
  createdAt: "2025-01-01",
  status: { name: "To read" },
  authors: [{ name: "Marie D’Arcy" }],
  narrators: [{ name: "René West" }],
  tags: [{ name: "Mystery" }],
  collections: [{ uuid: "summer", name: "Summer" }],
  series: [{ name: "Test", position: 10, uuid: "series", featured: "true" }],
  ebook: { downloadStatus: "DOWNLOADED" },
  audiobook: { downloadStatus: "NONE" },
  readaloud: { downloadStatus: "NONE", status: "PROCESSING" },
} as unknown as BookWithRelations
const other = {
  ...book,
  title: "Winter Light",
  uuid: second,
  authors: [],
  narrators: [],
  series: [{ ...book.series[0]!, position: 2 }],
}
const index: LibraryIndex = {
  next: new Set([first]),
  shortlist: new Map([
    [first, 1],
    [second, 0],
  ]),
  personal: new Map(),
  durations: new Map([[first, 3600]]),
  now: Date.now(),
  xray: new Set([first]),
  shelves: new Map([["shelf", new Set([first])]]),
}

test("search terms may span title, author, narrator and tag despite punctuation and accents", () => {
  expect(searchLibrary([other, book], "Cloud's darcy rene myst")).toEqual([
    book,
  ])
  expect(searchLibrary([other, book], "winter rene")).toEqual([])
})

test("offline means the specific selected format is on device; an unfinished sync is not a read-along", () => {
  expect(
    libraryBooks(
      [book],
      { ...initialFilter, format: "audiobook", downloaded: true },
      index,
    ),
  ).toEqual([])
  expect(
    libraryBooks(
      [book],
      { ...initialFilter, format: "ebook", downloaded: true },
      index,
    ),
  ).toEqual([book])
  expect(
    libraryBooks([book], { ...initialFilter, format: "readaloud" }, index),
  ).toEqual([])
})

test("a saved filter uses current shelf, personalized status, duration and X-Ray, not a snapshot of its matches", () => {
  const rules = {
    ...initialFilter,
    shelf: "shelf",
    series: "Next in series" as const,
    shortlisted: true,
    xray: true,
    maxHours: 2,
    status: "To read",
    collection: "summer",
  }
  const books = [other, book]
  expect(libraryBooks(books, rules, index)).toEqual([book])
  expect(
    libraryBooks(books, rules, {
      ...index,
      personal: new Map([[first, { disposition: "paused" }]]),
    }),
  ).toEqual([])
  expect(libraryBooks(books, rules, { ...index, shelves: new Map() })).toEqual(
    [],
  )
  expect(libraryBooks(books, { ...initialFilter, maxHours: 1 }, index)).toEqual(
    [],
  )
})

test("series and Shortlist sort numerically; unknown duration stays last in either direction", () => {
  const books = [book, other]
  for (const sort of ["Series order", "Shortlist order"] as const)
    expect(libraryBooks(books, { ...initialFilter, sort }, index)).toEqual([
      other,
      book,
    ])
  for (const sort of ["Shortest first", "Longest first"] as const)
    expect(
      libraryBooks([other, book], { ...initialFilter, sort }, index),
    ).toEqual([book, other])
  expect(books[0]).toBe(book)
})
