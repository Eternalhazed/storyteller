import { expect, test } from "vitest"

import { PLAY_FROM_HERE_ACTION, describeReturnPill } from "./returnPill"

const detached = {
  target: "narration" as const,
  page: 140,
  direction: "behind" as const,
  canPlayHere: true,
  narrationHeld: false,
}

test("returning to narration names the narrated page and its direction", () => {
  const pill = describeReturnPill(detached)
  expect(pill.place).toBe("p. 140")
  expect(pill.accessibilityLabel).toBe("Return to narration, page 140, behind")
  expect(pill.disabled).toBe(false)
})

test("Play from here stays available to screen readers", () => {
  expect(describeReturnPill(detached).accessibilityActions).toEqual([
    { name: PLAY_FROM_HERE_ACTION, label: "Play from here" },
  ])
})

test("held narration disables Return and withholds Play from here", () => {
  const pill = describeReturnPill({ ...detached, narrationHeld: true })
  expect(pill.disabled).toBe(true)
  expect(pill.accessibilityActions).toEqual([])
})

test("returning to the previous place falls back to its title without a page", () => {
  const pill = describeReturnPill({
    target: "place",
    page: undefined,
    fallback: "Chapter 3",
    direction: "ahead",
    canPlayHere: false,
    narrationHeld: false,
  })
  expect(pill.place).toBe("Chapter 3")
  expect(pill.accessibilityLabel).toBe("Return to where I was, Chapter 3")
  expect(pill.accessibilityActions).toEqual([])
})
