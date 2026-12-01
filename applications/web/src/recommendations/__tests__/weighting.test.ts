import { describe, expect, it } from "vitest"

import {
  applyDiversity,
  lengthBucket,
  preferenceLabel,
} from "@/recommendations/weighting"

describe("series preferences", () => {
  it("labels a pick that crosses the reader's preferences instead of hiding it", () => {
    const prefs = {
      seriesShape: "series" as const,
      seriesLength: ["long"] as const,
      needsAudio: false,
    }
    expect(preferenceLabel({ seriesBooks: 14, hasAudio: true }, prefs)).toBe(
      null,
    )
    expect(preferenceLabel({ seriesBooks: 6, hasAudio: true }, prefs)).toBe(
      "Shorter: 6 books",
    )
    expect(preferenceLabel({ seriesBooks: null, hasAudio: true }, prefs)).toBe(
      "Standalone",
    )
    expect(
      preferenceLabel(
        { seriesBooks: 4, hasAudio: true },
        { ...prefs, seriesShape: "standalone" },
      ),
    ).toBe("Part of a series: 4 books")
  })

  it("matches either selected length, and names a length between them", () => {
    const prefs = {
      seriesShape: "series" as const,
      seriesLength: ["medium", "long"] as const,
      needsAudio: false,
    }
    for (const seriesBooks of [6, 14]) {
      expect(preferenceLabel({ seriesBooks, hasAudio: true }, prefs)).toBe(null)
    }
    expect(preferenceLabel({ seriesBooks: 3, hasAudio: true }, prefs)).toBe(
      "Shorter: 3 books",
    )
    expect(
      preferenceLabel(
        { seriesBooks: 6, hasAudio: true },
        { ...prefs, seriesLength: ["short", "long"] },
      ),
    ).toBe("Between preferred lengths: 6 books")
  })

  it("says nothing for Any and Either", () => {
    const prefs = {
      seriesShape: "either" as const,
      seriesLength: [],
      needsAudio: false,
    }
    expect(preferenceLabel({ seriesBooks: 3, hasAudio: true }, prefs)).toBe(
      null,
    )
    expect(preferenceLabel({ seriesBooks: null, hasAudio: false }, prefs)).toBe(
      null,
    )
  })

  it("marks books without an audiobook for a reader who listens", () => {
    expect(
      preferenceLabel(
        { seriesBooks: null, hasAudio: false },
        { seriesShape: "either", seriesLength: [], needsAudio: true },
      ),
    ).toBe("Ebook only")
  })

  it("buckets series by their main books", () => {
    expect([1, 2, 4, 5, 9, 10].map(lengthBucket)).toEqual([
      null,
      "short",
      "short",
      "medium",
      "medium",
      "long",
    ])
  })
})

describe("diversity", () => {
  it("allows two per author, one per series, one stretch, best first", () => {
    const item = (
      identity: string,
      author: string,
      score: number,
      extra = {},
    ) => ({
      identity,
      authors: [author],
      seriesKey: null as string | null,
      stretch: false,
      score,
      ...extra,
    })
    const kept = applyDiversity(
      [
        item("a1", "Ann", 90),
        item("a2", "Ann", 80),
        item("a3", "Ann", 95),
        item("s1", "Sam", 70, { seriesKey: "x" }),
        item("s2", "Sid", 85, { seriesKey: "x" }),
        item("t1", "Tom", 60, { stretch: true }),
        item("t2", "Tim", 65, { stretch: true }),
      ],
      10,
    )
    expect(kept.map((each) => each.identity)).toEqual(["a3", "a1", "s2", "t2"])
  })
})
