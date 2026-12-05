import { createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, test, vi } from "vitest"

import { AudibleRating, formatAudibleRating } from "./AudibleRating"

vi.mock("./ui/text", () => ({
  Text: ({
    children,
    accessibilityLabel,
  }: {
    children: ReactNode
    accessibilityLabel?: string
  }) => createElement("span", { "aria-label": accessibilityLabel }, children),
}))

const rating = {
  average: 4.580482,
  count: 20_371,
  reviews: 810,
  asin: "EXAMPLE",
}

test.each([
  [20_371, "20k"],
  [1_234, "1.2k"],
  [63, "63"],
])("formats %d ratings on compact cards", (count, display) => {
  expect(formatAudibleRating({ ...rating, count }, true, "en-US").text).toBe(
    `★ 4.6 (${display})`,
  )
})

test("keeps full counts and averages readable in the reader's locale", () => {
  expect(formatAudibleRating(rating, false, "en-US")).toEqual({
    text: "★ 4.6 · 20,371 ratings · 810 reviews",
    accessibilityLabel:
      "Rated 4.6 out of 5 by 20,371 Audible listeners, 810 reviews",
  })
  expect(
    formatAudibleRating({ ...rating, reviews: 1 }, false, "de-DE").text,
  ).toBe("★ 4,6 · 20.371 ratings · 1 review")
  expect(
    formatAudibleRating({ ...rating, count: 1_234 }, true, "de-DE").text,
  ).toBe("★ 4,6 (1,2k)")
})

test("renders no rating or source label when a rating is null or absent", () => {
  expect(
    renderToStaticMarkup(createElement(AudibleRating, { rating: null })),
  ).toBe("")
  expect(
    renderToStaticMarkup(createElement(AudibleRating, { compact: true })),
  ).toBe("")
})
