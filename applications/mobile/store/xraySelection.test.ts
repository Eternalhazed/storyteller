import assert from "node:assert/strict"
import { test } from "vitest"

import {
  XRAY_SCHEMA_VERSION,
  type Xray,
  viewXray,
} from "@storyteller/xray/view"

import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"

import { getXraySnapshot } from "./xrayBoundary"
import { getScopedXrayEntities } from "./xrayNavigation"
import { getSelectionXray, getXraySelectionFacts } from "./xraySelection"

const xray: Xray = {
  schemaVersion: XRAY_SCHEMA_VERSION,
  generator: { model: "test", version: 1 },
  source: { sha256: "test" },
  chapters: [
    {
      id: "chapter",
      href: "EPUB/chapter.xhtml",
      start: 0,
      lengths: Array<number>(10).fill(1000),
    },
  ],
  segments: [
    { start: 0, end: 3, summary: null },
    { start: 3, end: 6, summary: null },
    { start: 6, end: 7, summary: null },
    { start: 7, end: 9, summary: null },
  ],
  entities: [
    {
      id: 0,
      type: "character",
      names: [
        { text: "The stranger", at: 0 },
        { text: "Captain Grey", at: 7 },
      ],
      aliases: [
        { text: "The stranger", at: 0 },
        { text: "Captain Grey", at: 7 },
      ],
      descriptions: [
        { text: "A visitor.", at: 2 },
        { text: "The ship's captain.", at: 8 },
      ],
      facts: [
        { text: "Wears a coat.", at: 2, sentence: 0 },
        { text: "Carries a bag.", at: 5, sentence: 5 },
        { text: "Boards the ship.", at: 6, sentence: 6 },
        { text: "Commands the ship.", at: 8, sentence: 7 },
      ],
      mentions: [
        [0, 0],
        [5, 0],
        [6, 0],
        [7, 1],
        [9, 1],
      ],
    },
  ],
  sentences: {
    0: "The stranger wore a coat.",
    5: "The stranger carried a bag.",
    6: "The stranger boarded the ship.",
    7: "Captain Grey commanded the ship.",
  },
}

function selection(text: string, progression = 0.5): ReadiumLocator {
  return {
    href: "chapter.xhtml",
    type: "application/xhtml+xml",
    locations: { progression },
    text: { highlight: text },
  }
}

function lookup(
  selected: ReadiumLocator | null,
  boundary: number,
  start = 0,
  index: Xray | null = xray,
) {
  const snapshot =
    index &&
    getXraySnapshot({
      xray: index,
      mode: "text",
      locator: {
        ...selection(""),
        locations: {
          textStart: start * 1000,
          textEnd: (boundary + 1) * 1000,
          textLength: 10000,
        },
      },
    })
  const views =
    index && snapshot
      ? getScopedXrayEntities({
          xray: index,
          views: viewXray(index, snapshot.boundary),
          snapshot,
          scope: "now",
          type: null,
        })
      : []
  return getSelectionXray({ xray: index, snapshot, views, selection: selected })
}

test("a selection cannot expand the page via layout progression or a fragment", () => {
  for (const selected of [
    selection("The stranger", 0.99),
    selection("The stranger", Number.NaN),
    { ...selection("The stranger"), locations: { fragments: ["chapter-s9"] } },
  ]) {
    const result = lookup(selected, 2)!
    assert.equal(result.boundary, 2)
    assert.equal(result.entity.name, "The stranger")
    assert.equal(result.entity.description, "A visitor.")
    assert.deepEqual(result.entity.mentions, [0])
    assert.deepEqual(
      result.entity.facts.map((fact) => fact.at),
      [2],
    )
  }
})

test("future aliases stay hidden until the page actually reaches the reveal", () => {
  assert.equal(lookup(selection("Captain Grey", 0.99), 6), null)
  const result = lookup(selection("Captain Grey", 0.1), 7)!
  assert.equal(result.boundary, 7)
  assert.equal(result.entity.name, "Captain Grey")
  assert.equal(result.entity.description, "A visitor.")
  assert.ok(result.entity.facts.every((fact) => fact.at <= 7))
  assert.equal(
    lookup(selection("The stranger"), 8)!.entity.description,
    "The ship's captain.",
  )
})

test("a stale highlight, a different resource or an off-page name cannot open a card", () => {
  assert.equal(lookup(selection("The stranger"), 4, 1), null)
  assert.equal(lookup(selection("The stranger"), 5, 1)?.entity.id, 0)
  for (const href of ["unknown.xhtml", "bad%href.xhtml"]) {
    assert.equal(lookup({ ...selection("The stranger"), href }, 5), null)
  }
})

test("phrases containing known names work; empty, unknown and unlocated text do not", () => {
  assert.equal(lookup(selection("said The stranger quietly"), 2)?.entity.id, 0)
  assert.equal(lookup(selection("A different person"), 9), null)
  assert.equal(lookup(selection("The stranger"), 2, 0, null), null)
  assert.equal(lookup(null, 2), null)
  assert.equal(lookup(selection("  "), 2), null)
  assert.equal(lookup(selection("The stranger"), -1), null)
})

test("the compact card has at most the two most recent visible facts", () => {
  const result = lookup(selection("The stranger"), 8)!
  assert.deepEqual(
    getXraySelectionFacts(result.entity).map((fact) => [fact.at, fact.text]),
    [
      [8, xray.sentences[7]],
      [6, xray.sentences[6]],
    ],
  )
  assert.deepEqual(
    result.entity.facts.map((fact) => fact.at),
    [2, 5, 6, 8],
  )
  assert.deepEqual(getXraySelectionFacts({ ...result.entity, facts: [] }), [])
  assert.deepEqual(
    getXraySelectionFacts({
      ...result.entity,
      facts: [{ at: 2, sentence: 1, text: "Only fact" }],
    }),
    [{ at: 2, sentence: 1, text: "Only fact" }],
  )
})

test("the common word will is not the character Will, and the longest known alias wins", () => {
  const names: Xray = {
    ...xray,
    entities: [
      {
        ...xray.entities[0]!,
        id: 1,
        names: [{ at: 0, text: "Will" }],
        aliases: [{ at: 0, text: "Will" }],
        mentions: [[0, 0]],
      },
      {
        ...xray.entities[0]!,
        id: 2,
        names: [{ at: 0, text: "Captain Will" }],
        aliases: [{ at: 0, text: "Captain Will" }],
        mentions: [[1, 0]],
      },
    ],
  }
  assert.equal(lookup(selection("will"), 5, 0, names), null)
  assert.equal(lookup(selection("Will"), 5, 0, names)?.entity.id, 1)
  assert.equal(
    lookup(selection("said Captain Will quietly"), 5, 0, names)?.entity.id,
    2,
  )
  assert.equal(
    lookup(selection("Will"), 5, 0, { ...names, entities: [] }),
    null,
  )
})

test("recent card facts use their source sentences when their visibility stamps tie", () => {
  const result = lookup(selection("The stranger"), 8)!
  const facts = [
    { at: 8, sentence: 1, text: "Early" },
    { at: 8, sentence: 7, text: "Latest" },
    { at: 8, sentence: 5, text: "Recent" },
  ]
  assert.deepEqual(
    getXraySelectionFacts({ ...result.entity, facts }).map(
      (fact) => fact.sentence,
    ),
    [7, 5],
  )
})
