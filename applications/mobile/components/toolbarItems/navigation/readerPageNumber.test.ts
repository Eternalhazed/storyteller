import { expect, test } from "vitest"

import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"

import {
  getReaderBookPage,
  withNarrationPagePosition,
} from "./readerPageNumber"

const viewport: ReadiumLocator = {
  href: "Text/chapter.xhtml",
  type: "application/xhtml+xml",
  locations: {
    position: 117,
    progression: 0.39,
    totalProgression: 0.4,
    fragments: ["sentence-155"],
    cssSelector: "#sentence-155",
    textStart: 2641,
    textEnd: 2889,
  },
}

test("a viewport bookmark uses the narration's page number without changing its jump or visibility anchor", () => {
  const positionCount = 294
  const narrationTotalProgression = 0.53
  const bookmarked = withNarrationPagePosition(
    viewport,
    narrationTotalProgression,
    positionCount,
  )

  expect(bookmarked).toEqual({
    ...viewport,
    locations: { ...viewport.locations, position: 156 },
  })
  expect(getReaderBookPage(bookmarked, 0)).toBe(52)
  expect(
    getReaderBookPage(
      {
        ...viewport,
        locations: { totalProgression: narrationTotalProgression },
      },
      positionCount,
    ),
  ).toBe(52)
})

test("missing book positions do not destroy the measured viewport's page number", () => {
  const bookmarked = withNarrationPagePosition(viewport, 0.53, 0)

  expect(getReaderBookPage(bookmarked, 0)).toBe(39)
})
