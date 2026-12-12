import { expect, test } from "vitest"

import { serverPositionUpdated } from "@/store/actions"
import { type UUID } from "@/uuid"

import {
  type PassageContext,
  getBookSearchAnchors,
  getReaderViewportLocator,
  holdsPlayerPosition,
  passageSlice,
} from "./passageSlice"

const bookUuid = "e80a3778-5a7b-470e-bca9-2f74d3d3bc28" as UUID
const reader: PassageContext = { bookUuid, format: "ebook", surface: "text" }
const listener: PassageContext = {
  bookUuid,
  format: "readaloud",
  surface: "audio",
}
const chapter = (number: number) => ({
  href: `chapter${number}.xhtml`,
  type: "application/xhtml+xml",
})
const { actions, reducer } = passageSlice

function openReference(context: PassageContext = reader) {
  const request = actions.jump({
    ...context,
    origin: chapter(19),
    purpose: "reference",
    target: { locator: chapter(8) },
  })
  const requested = reducer(undefined, request)
  return reducer(
    requested,
    actions.moveCompleted({
      id: request.payload.id,
      viewport: { locator: chapter(8) },
    }),
  )
}

test("repeated jumps and preview page turns never replace the first return anchor", () => {
  const arrived = openReference()
  const browsing = reducer(
    arrived,
    actions.viewportChanged({ context: reader, locator: chapter(9) }),
  )
  const second = actions.jump({
    ...reader,
    origin: chapter(9),
    purpose: "reference",
    target: { locator: chapter(12) },
  })
  const requested = reducer(browsing, second)
  const moved = reducer(
    requested,
    actions.moveCompleted({
      id: second.payload.id,
      viewport: { locator: chapter(12) },
    }),
  )
  const result = reducer(moved, actions.command(reader, "return"))
  expect(result.navigation?.move?.target).toEqual({ locator: chapter(19) })
  expect(result.navigation?.viewport.locator).toEqual(chapter(12))
  expect(result.navigation?.preview).toBe(true)
})

test("search step navigation keeps one saved anchor, then Contents commits its jump", () => {
  const anchors = [chapter(21), chapter(32)]
  const first = actions.jump({
    ...reader,
    purpose: "reference",
    origin: chapter(19),
    target: { locator: anchors[0]! },
    search: { matches: anchors, index: 0 },
  })
  const before = reducer(
    reducer(undefined, first),
    actions.moveCompleted({
      id: first.payload.id,
      viewport: { locator: anchors[0]! },
    }),
  )
  const next = actions.jump({
    ...reader,
    purpose: "reference",
    origin: anchors[0]!,
    target: { locator: anchors[1]! },
    search: { matches: anchors, index: 1 },
  })
  const match = reducer(
    reducer(before, next),
    actions.moveCompleted({
      id: next.payload.id,
      viewport: { locator: anchors[1]! },
    }),
  )
  expect(
    reducer(match, actions.command(reader, "return")).navigation?.move?.target,
  ).toEqual({ locator: chapter(19) })

  const contents = actions.jump({
    ...reader,
    purpose: "chapter",
    origin: chapter(19),
    target: { locator: chapter(4) },
  })
  const moving = reducer(match, contents)
  expect(moving.navigation?.move?.purpose).toBe("chapter")
  expect(moving.navigation?.preview).toBe(false)
  expect(moving.navigation?.search).toBeUndefined()
  expect(moving.navigation?.anchor.locator).toEqual(chapter(19))
})

test("search can target the viewed chapter but never use it as a spoiler boundary", () => {
  const saved = chapter(19)
  const context = { ...reader, format: "readaloud" } as const
  const detached = reducer(
    undefined,
    actions.narrationDetached({
      context,
      locator: chapter(30),
    }),
  )
  expect(getBookSearchAnchors(detached.navigation, saved)).toEqual({
    boundary: saved,
    chapter: chapter(30),
  })
  const reference = actions.jump({
    ...context,
    purpose: "reference",
    origin: saved,
    target: { locator: chapter(37) },
  })
  const preview = reducer(
    reducer(detached, reference),
    actions.moveCompleted({
      id: reference.payload.id,
      viewport: { locator: chapter(37) },
    }),
  )
  expect(getBookSearchAnchors(preview.navigation, chapter(20))).toEqual({
    boundary: saved,
    chapter: chapter(37),
  })
})

test("narrated preview never holds audio progress until deliberately playing from there", () => {
  const narrated: PassageContext = { ...reader, format: "readaloud" }
  const reference = actions.jump({
    ...narrated,
    purpose: "reference",
    origin: chapter(19),
    target: { locator: chapter(8) },
  })
  const requested = reducer(undefined, reference)
  expect(holdsPlayerPosition(requested.navigation!)).toBe(false)
  const arrived = reducer(
    requested,
    actions.moveCompleted({
      id: reference.payload.id,
      viewport: { locator: chapter(8) },
    }),
  )
  expect(holdsPlayerPosition(arrived.navigation!)).toBe(false)
  const returning = reducer(
    arrived,
    actions.command(narrated, "reveal-narration"),
  )
  expect(holdsPlayerPosition(returning.navigation!)).toBe(false)
  const playHere = actions.jump({
    ...narrated,
    purpose: "play-here",
    origin: chapter(8),
    target: { locator: chapter(8) },
  })
  expect(holdsPlayerPosition(reducer(arrived, playHere).navigation!)).toBe(true)
})

test("a failed return and a stale native completion do not clear the anchor", () => {
  const back = actions.command(reader, "return")
  const requested = reducer(openReference(), back)
  const failed = reducer(requested, actions.moveFailed({ id: back.payload.id }))
  const retry = actions.command(reader, "retry")
  const retrying = reducer(failed, retry)
  const stale = reducer(
    retrying,
    actions.moveCompleted({
      id: back.payload.id,
      viewport: { locator: chapter(19) },
    }),
  )
  expect(stale.navigation?.move?.id).toBe(retry.payload.id)
  expect(stale.navigation?.anchor.locator).toEqual(chapter(19))
  expect(
    reducer(
      stale,
      actions.moveCompleted({
        id: retry.payload.id,
        viewport: { locator: chapter(19) },
      }),
    ).navigation,
  ).toBeNull()
})

test("Continue here targets the page actually browsed, not the first preview target", () => {
  const browsing = reducer(
    openReference(),
    actions.viewportChanged({ context: reader, locator: chapter(9) }),
  )
  const keep = actions.command(reader, "continue")
  const pending = reducer(browsing, keep)
  expect(pending.navigation?.move?.target).toEqual({ locator: chapter(9) })
  expect(pending.navigation?.anchor.locator).toEqual(chapter(19))
  expect(
    reducer(
      pending,
      actions.moveCompleted({
        id: keep.payload.id,
        viewport: { locator: chapter(9) },
      }),
    ).navigation,
  ).toBeNull()
})

test("a newer remote position is offered only after returning from a preview", () => {
  const a = { bookUuid, locator: chapter(25), timestamp: 2000 }
  const b = { bookUuid, locator: chapter(20), timestamp: 1000 }
  const queued = reducer(
    reducer(openReference(), serverPositionUpdated(a)),
    serverPositionUpdated(b),
  )
  expect(
    reducer(queued, actions.command(reader, "remote")).navigation?.move,
  ).toBeNull()
  expect(queued.navigation?.viewport.locator).toEqual(chapter(8))

  const back = actions.command(reader, "return")
  const returning = reducer(queued, back)
  const atOrigin = reducer(
    returning,
    actions.moveCompleted({
      id: back.payload.id,
      viewport: { locator: chapter(19) },
    }),
  )
  const choosing = reducer(atOrigin, actions.command(reader, "remote"))
  expect(choosing.navigation?.move?.target).toEqual({ locator: chapter(25) })
})

test("a normal chapter jump is not provisional but offers undo", () => {
  const jump = actions.jump({
    ...reader,
    origin: chapter(1),
    purpose: "chapter",
    target: { locator: chapter(3) },
  })
  const moving = reducer(undefined, jump)
  const arrived = reducer(
    moving,
    actions.moveCompleted({
      id: jump.payload.id,
      viewport: { locator: chapter(3) },
    }),
  )
  expect(arrived.navigation?.preview).toBe(false)
  expect(
    reducer(arrived, actions.command(reader, "return")).navigation?.move
      ?.target,
  ).toEqual({ locator: chapter(1) })
})

test("leaving listening mode restores the exact track and timestamp before clearing the preview", () => {
  const jump = actions.jump({
    ...listener,
    origin: chapter(19),
    purpose: "reference",
    target: { locator: chapter(8) },
  })
  const pending = reducer(undefined, jump)
  const origin = {
    locator: chapter(19),
    audio: { relativeUri: "track-4.m4b", seconds: 1234.567 },
  }
  const captured = reducer(
    pending,
    actions.originCaptured({ id: jump.payload.id, origin }),
  )
  const previewing = reducer(
    captured,
    actions.moveCompleted({
      id: jump.payload.id,
      viewport: { locator: chapter(8) },
    }),
  )
  expect(
    reducer(previewing, actions.command(reader, "leave")).navigation,
  ).toEqual(previewing.navigation)
  const leaving = reducer(previewing, actions.command(listener, "leave"))
  expect(leaving.navigation?.move).toMatchObject({
    purpose: "leave",
    target: origin,
  })
})

test("a manual move detaches and a visible sentence reattaches only the narrated viewport", () => {
  const text: PassageContext = { ...listener, surface: "text" }
  const detached = reducer(
    undefined,
    actions.narrationDetached({ context: text, locator: chapter(25) }),
  )
  expect(detached.navigation).toMatchObject({
    detached: true,
    preview: false,
    viewport: { locator: chapter(25) },
  })
  const pagedAhead = reducer(
    detached,
    actions.viewportChanged({ context: text, locator: chapter(26) }),
  )
  const measured = (context: PassageContext, sentenceVisible: boolean) =>
    actions.narrationViewportMeasured({
      context,
      locator: chapter(26),
      released: false,
      sentenceVisible,
    })
  expect(
    reducer(pagedAhead, measured(listener, true)).navigation?.viewport.locator,
  ).toEqual(chapter(26))
  expect(reducer(pagedAhead, measured(text, false)).navigation?.detached).toBe(
    true,
  )
  expect(reducer(pagedAhead, measured(text, true)).navigation).toBeNull()
  expect(
    reducer(openReference(text), measured(text, true)).navigation?.preview,
  ).toBe(true)
})

test("bookmarking a detached page uses the current viewport rather than the saved narration", () => {
  const text: PassageContext = { ...listener, surface: "text" }
  const detached = reducer(
    undefined,
    actions.narrationDetached({ context: text, locator: chapter(25) }),
  )
  const browsed = reducer(
    detached,
    actions.viewportChanged({ context: text, locator: chapter(26) }),
  )
  const saved = chapter(19)
  expect(getReaderViewportLocator(browsed.navigation, text) ?? saved).toEqual(
    chapter(26),
  )
  expect(
    getReaderViewportLocator(browsed.navigation, listener) ?? saved,
  ).toEqual(saved)
  expect(getReaderViewportLocator(browsed.navigation, reader) ?? saved).toEqual(
    saved,
  )
  expect(
    getReaderViewportLocator(openReference(reader).navigation, reader) ?? saved,
  ).toEqual(chapter(8))
  expect(
    getReaderViewportLocator(openReference(listener).navigation, listener) ??
      saved,
  ).toEqual(chapter(8))
  const following = reducer(
    browsed,
    actions.narrationViewportMeasured({
      context: text,
      locator: chapter(26),
      released: false,
      sentenceVisible: true,
    }),
  )
  expect(getReaderViewportLocator(following.navigation, text) ?? saved).toEqual(
    saved,
  )
})

test.each([true, false])(
  "a lookup freezes following and releases according to live sentence visibility (%s)",
  (sentenceVisible) => {
    const text: PassageContext = { ...listener, surface: "text" }
    const locator = chapter(18)
    const protectedView = reducer(
      undefined,
      actions.narrationProtectionStarted(text),
    )
    const whileLookingUp = reducer(
      protectedView,
      actions.narrationViewportMeasured({
        context: text,
        locator,
        released: false,
        sentenceVisible: false,
      }),
    )
    expect(whileLookingUp.navigation).toBeNull()
    const released = reducer(
      whileLookingUp,
      actions.narrationViewportMeasured({
        context: text,
        locator,
        released: true,
        sentenceVisible,
      }),
    )
    expect(released.narrationHold).toBeNull()
    if (sentenceVisible) {
      expect(released.navigation).toBeNull()
    } else {
      expect(released.navigation).toMatchObject({
        detached: true,
        viewport: { locator },
      })
    }
  },
)

test("resume waits for the lookup to close and supersedes neither the viewed page nor its hold", () => {
  const text: PassageContext = { ...listener, surface: "text" }
  const locator = chapter(23)
  const detached = reducer(
    undefined,
    actions.narrationDetached({ context: text, locator }),
  )
  const holding = reducer(detached, actions.narrationProtectionStarted(text))
  const play = actions.command(text, "resume-narration")
  expect(reducer(holding, play).navigation?.move).toBeNull()
  const released = reducer(
    holding,
    actions.narrationViewportMeasured({
      context: text,
      locator,
      released: true,
      sentenceVisible: false,
    }),
  )
  expect(reducer(released, play).navigation?.move).toMatchObject({
    id: play.payload.id,
    purpose: "resume-narration",
    target: { locator },
  })
})

test("Contents leaves a paused read-along reference preview and commits a chapter jump", () => {
  const text: PassageContext = { ...listener, surface: "text" }
  const contents = actions.jump({
    ...text,
    purpose: "chapter",
    origin: chapter(19),
    target: { locator: chapter(25) },
  })
  const pending = reducer(openReference(text), contents)
  expect(pending.navigation?.preview).toBe(false)
  expect(pending.navigation?.move?.purpose).toBe("chapter")
  const arrived = reducer(
    pending,
    actions.moveCompleted({
      id: contents.payload.id,
      viewport: { locator: chapter(25) },
    }),
  )
  expect(
    reducer(arrived, actions.command(text, "return")).navigation?.move?.target,
  ).toEqual({ locator: chapter(19) })
})
