import assert from "node:assert/strict"
import { test } from "vitest"

import { bookProgressFraction, formatBookPercent } from "./miniPlayerProgress"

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
