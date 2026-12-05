import { expect, test } from "vitest"

import { getSeriesProgressBar } from "./seriesProgressBar"

const read = { rank: 2, released: true } as const
const reading = { rank: 1, released: true } as const
const owned = { rank: 0, released: true } as const
const missing = { rank: undefined, released: true }
const announced = { rank: undefined, released: false }

test("a short series keeps one segment per book, distinguishing unread shelf copies and announcements", () => {
  const { compact, runs } = getSeriesProgressBar([
    read,
    read,
    reading,
    owned,
    missing,
    announced,
  ])
  expect(compact).toBe(false)
  expect(runs).toEqual([
    { tone: "read", count: 1 },
    { tone: "read", count: 1 },
    { tone: "reading", count: 1 },
    { tone: "owned", count: 1 },
    { tone: "missing", count: 1 },
    { tone: "announced", count: 1 },
  ])
})

test("long series preserve proportions and holes rather than merging equal states across a gap", () => {
  const { compact, runs } = getSeriesProgressBar([
    ...Array.from({ length: 20 }, () => read),
    missing,
    ...Array.from({ length: 20 }, () => read),
    announced,
    announced,
  ])
  expect(compact).toBe(true)
  expect(runs).toEqual([
    { tone: "read", count: 20 },
    { tone: "missing", count: 1 },
    { tone: "read", count: 20 },
    { tone: "announced", count: 2 },
  ])
})

test("the current book keeps its own accented segment within a long run of read books", () => {
  const rows = Array.from({ length: 52 }, () => read)
  expect(getSeriesProgressBar(rows, 14)).toEqual({
    compact: true,
    runs: [
      { tone: "read", count: 14 },
      { tone: "read", count: 1, current: true },
      { tone: "read", count: 37 },
    ],
  })
})
