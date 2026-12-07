import { type HelperTurn } from "@storyteller/web/src/recommendations/helper"
import {
  NO_LIMITS,
  limitLabels,
} from "@storyteller/web/src/recommendations/limits"
import { type PickView } from "@storyteller/web/src/recommendations/types"
import { type UUID } from "@storyteller/web/src/uuid"
import { describe, expect, test } from "vitest"

import {
  activeLimits,
  helperHistory,
  helperHistoryText,
  withDictation,
} from "./helperTranscript"

const lookup: HelperTurn = {
  reply: "I'll look that up.",
  chips: [],
  result: {
    intent: "get",
    cards: [
      {
        work: {
          title: "The Gates of Rome",
          authors: ["Conn Iggulden"],
          series: { name: "Emperor", position: 1 },
          language: "en",
          ids: {},
          key: "audible:1",
          coverUrl: null,
          releaseDate: null,
          runtimeMinutes: null,
          pages: null,
          narrators: [],
          description: null,
          rating: null,
        },
        series: null,
        state: "get",
        bookUuid: null,
      },
    ],
    questions: [],
    notFound: ["The Glass Lighthouse"],
  },
}

describe("helper history", () => {
  test("carries the books a reply showed, so a follow-up can name them", () => {
    const [, helper, reader] = helperHistory([
      { role: "reader", text: "Get me The Gates of Rome" },
      { role: "helper", text: lookup.reply, turn: lookup },
      { role: "reader", text: "No, the second one in that series" },
    ])
    expect(helper).toEqual({
      role: "helper",
      text: "I'll look that up.\n[Shown: The Gates of Rome by Conn Iggulden (Emperor #1), can be requested; not found: The Glass Lighthouse]",
    })
    expect(reader).toEqual({
      role: "reader",
      text: "No, the second one in that series",
    })
  })

  test("numbers the picks a reply showed, so “the second one” is the second", () => {
    const card = lookup.result?.intent === "get" ? lookup.result.cards[0] : null
    if (!card) throw new Error("fixture")
    const pick = (title: string, author: string, index: number): PickView => ({
      uuid: `0000000${index}-0000-0000-0000-000000000000` as UUID,
      roundUuid: "00000000-0000-0000-0000-000000000009" as UUID,
      section: "asked",
      work: { ...card.work, title, authors: [author], series: null },
      reason: "",
      why: "",
      evidence: [],
      label: null,
      pill: null,
      note: null,
      series: null,
      anchorTitle: null,
      state: "new",
      requestUuid: null,
      availableFormat: null,
    })
    const turn: HelperTurn = {
      reply: "Two for you.",
      chips: [],
      result: {
        intent: "wish",
        round: {
          uuid: "00000000-0000-0000-0000-000000000009" as UUID,
          trigger: "wish",
          kind: "full",
          status: "done",
          stage: null,
          error: null,
          createdAt: "2026-12-01T00:00:00Z",
          finishedAt: "2026-12-01T00:00:00Z",
        },
        picks: [
          pick("Quarter Share", "Nathan Lowell", 1),
          pick("Killer of Men", "Christian Cameron", 2),
        ],
      },
    }
    expect(helperHistoryText(turn)).toBe(
      "Two for you.\n[Shown: picks for this request: 1. Quarter Share by Nathan Lowell; 2. Killer of Men by Christian Cameron]",
    )
  })

  test("stays within the server's message limits", () => {
    const long = { ...lookup, reply: "x".repeat(990) }
    const entries = Array.from({ length: 30 }, () => ({
      role: "helper" as const,
      text: long.reply,
      turn: long,
    }))
    const history = helperHistory(entries)
    expect(history).toHaveLength(20)
    expect(Math.max(...history.map((each) => each.text.length))).toBe(1000)
  })
})

describe("withDictation", () => {
  test("adds what was said after the typed draft", () => {
    expect(
      withDictation("Something like  ", " Master and Commander. ", 100),
    ).toBe("Something like Master and Commander.")
    expect(withDictation("", "A new series", 100)).toBe("A new series")
  })

  test("keeps the box within its limit", () => {
    expect(withDictation("abc", "defgh", 6)).toBe("abc de")
  })
})

describe("conversation limits", () => {
  test("carries the latest helper turn's limits; older saved turns have none", () => {
    const limits = {
      ...NO_LIMITS,
      minSeriesBooks: 5,
      excludeSubjects: ["mysteries"],
    }
    expect(activeLimits([])).toEqual(NO_LIMITS)
    expect(
      activeLimits([
        { role: "helper", text: "Old", turn: lookup },
        { role: "reader", text: "Military only" },
      ]),
    ).toEqual(NO_LIMITS)
    expect(
      activeLimits([
        { role: "helper", text: "Hi", turn: { ...lookup, limits } },
        { role: "reader", text: "More like that" },
      ]),
    ).toEqual(limits)
    expect(limitLabels(limits)).toEqual([
      { label: "Series of 5+ books", remove: "Any series length is fine." },
      { label: "No mysteries", remove: "You can include mysteries again." },
    ])
  })

  test("reads a turn saved before themes existed as having none", () => {
    const { themes: _, ...older } = {
      ...NO_LIMITS,
      minSeriesBooks: 5,
    }
    const limits = activeLimits([
      {
        role: "helper",
        text: "Hi",
        turn: { ...lookup, limits: older as typeof NO_LIMITS },
      },
    ])
    expect(limits).toEqual({ ...NO_LIMITS, minSeriesBooks: 5 })
    expect(limitLabels(limits)).toEqual([
      { label: "Series of 5+ books", remove: "Any series length is fine." },
    ])
  })
})
