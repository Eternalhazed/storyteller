import assert from "node:assert/strict"
import { test } from "vitest"

import {
  bookProgressFraction,
  formatBookPercent,
  formatPages,
  nextProgressChoice,
  progressChoices,
} from "./miniPlayerProgress"

test("cycling wraps to chapter pages without offering audio for an ebook", () => {
  const text = progressChoices("ebook")
  const synced = progressChoices("readaloud")
  assert.equal(
    nextProgressChoice(text, "pages-left", "book").title,
    "Chapter pages",
  )
  assert.equal(
    nextProgressChoice(synced, "pages-left", "book").title,
    "Chapter time left",
  )
  assert.equal(
    nextProgressChoice(synced, "audio", "chapter").title,
    "Book time left",
  )
  assert.equal(
    nextProgressChoice(synced, "audio", "book").title,
    "Chapter pages",
  )
})

test("remaining pages exclude the current page, including a partial last page", () => {
  assert.equal(formatPages(1, 7, true), "2 pages left")
  assert.equal(formatPages(6, 7, true), "1 page left")
  assert.equal(formatPages(7, 7, true), "0 pages left")
})

test("page estimates stay within the loaded edition, or hide without positions", () => {
  assert.equal(formatPages(0, 7, false), "p. 1/3")
  assert.equal(formatPages(19, 7, false), "p. 3/3")
  assert.equal(formatPages(19, 7, true), "0 pages left")
  assert.equal(formatPages(1, 0, true), null)
})

test("a missing or broken total progression reads as the start of the book", () => {
  assert.equal(bookProgressFraction(undefined), 0)
  assert.equal(bookProgressFraction(Number.NaN), 0)
})

test("progression outside the book is clamped, so the label never passes 100%", () => {
  assert.equal(formatBookPercent(bookProgressFraction(1.02), "book"), "100%")
  assert.equal(formatBookPercent(bookProgressFraction(-0.1), "book"), "0%")
})

test("in chapter scope the percentage says it belongs to the book", () => {
  assert.equal(formatBookPercent(0.524, "book"), "52%")
  assert.equal(formatBookPercent(0.524, "chapter"), "52% of book")
})
