import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

import { afterEach, describe, expect, test, vi } from "vitest"

const platforms = [
  ["Android", "./android/src/main/java/expo/modules/readium/EpubView.kt"],
  ["iOS", "./ios/EPUBView.swift"],
] as const

// Run the installed recognizer code against touch events and a controlled
// clock. The host WebView and its native bridge are not part of this harness.
function reader(script: string, path = "/pub/chapter.xhtml") {
  const document = Object.assign(new EventTarget(), {
    getSelection: () => selection,
  })
  const selection = { isCollapsed: true }
  const window = new EventTarget()
  const clicks: { sentence: string; x: number; y: number }[] = []
  const seeks: { fragment: string; resource: string; token: string }[] = []
  const scene = {
    window,
    document,
    location: new URL(path, "https://reader.test"),
    scrollX: 0,
    scrollY: 0,
    innerWidth: 800,
    innerHeight: 600,
    storyteller: {
      fragmentIds: ["first", "second"],
      sentenceTaps: undefined as
        | { end(event: Event): void; isCurrent(token: string): boolean }
        | undefined,
    },
    MouseEvent: class {
      constructor(
        readonly type: string,
        readonly init: MouseEventInit,
      ) {}
    },
    setTimeout,
    clearTimeout,
    onDoubleTap(fragment: string, resource: string, token: string) {
      seeks.push({ fragment, resource, token })
    },
  }
  runInNewContext(`${script}(onDoubleTap)`, scene)
  const { sentenceTaps } = scene.storyteller
  if (!sentenceTaps) throw new Error("Tap recognizer was not installed")

  const elements = new Map(
    scene.storyteller.fragmentIds.map((id) => [
      id,
      {
        id,
        isConnected: true,
        parentElement: {
          dispatchEvent({ init }: InstanceType<typeof scene.MouseEvent>) {
            clicks.push({
              sentence: id,
              x: init.clientX ?? 0,
              y: init.clientY ?? 0,
            })
          },
        },
      },
    ]),
  )
  const point = (x: number, y: number) => ({
    identifier: 0,
    clientX: x,
    clientY: y,
  })
  let now = 0
  const advance = (ms: number) => {
    now += ms
    vi.advanceTimersByTime(ms)
  }
  const start = () => {
    const event = new Event("touchstart")
    Object.defineProperties(event, {
      timeStamp: { value: now },
      touches: { value: [point(50, 50)] },
    })
    document.dispatchEvent(event)
  }
  const end = (sentence: string, x = 50, y = 50) => {
    const event = new Event("touchend", { cancelable: true })
    Object.defineProperties(event, {
      currentTarget: { value: elements.get(sentence) },
      timeStamp: { value: now },
      changedTouches: { value: [point(x, y)] },
    })
    if (elements.has(sentence)) sentenceTaps.end(event)
    if (!event.defaultPrevented) document.dispatchEvent(event)
    return event.defaultPrevented
  }
  return {
    clicks,
    seeks,
    scene,
    selection,
    advance,
    start,
    end,
    confirm: (token: string) => sentenceTaps.isCurrent(token),
    tap(sentence: string, x?: number, y?: number) {
      start()
      return end(sentence, x, y)
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe.each(platforms)("%s sentence taps", (_, path) => {
  const source = readFileSync(new URL(path, import.meta.url), "utf8")
  const script = /sentenceTapScript = """\s*([\s\S]+?)\s*"""/u.exec(source)?.[1]
  if (!script) throw new Error(`Missing recognizer in ${path}`)

  const setup = () => {
    vi.useFakeTimers()
    return reader(script)
  }

  test("nearby taps on the same sentence seek once without forwarding clicks", () => {
    const view = setup()
    expect(view.tap("first")).toBe(true)
    view.advance(349)
    expect(view.clicks).toEqual([])
    expect(view.tap("first", 55, 51)).toBe(true)
    view.advance(350)
    expect(view.seeks).toMatchObject([
      { fragment: "first", resource: "/pub/chapter.xhtml" },
    ])
    const [seek] = view.seeks
    assert.ok(seek)
    expect(view.confirm(seek.token)).toBe(true)
    expect(view.clicks).toEqual([])
  })

  test.each([
    ["nearby points on different sentences", "second", 51],
    ["distant points on one long sentence", "first", 180],
  ])("forwards both ordinary taps at %s", (_, sentence, x) => {
    const view = setup()
    view.tap("first")
    view.advance(60)
    view.tap(sentence, x)
    view.advance(350)
    expect(view.seeks).toEqual([])
    expect(view.clicks).toEqual([
      { sentence: "first", x: 50, y: 50 },
      { sentence, x, y: 50 },
    ])
  })

  test("forwards an unpaired tap only after the 350 ms window", () => {
    const view = setup()
    view.tap("first")
    view.advance(349)
    expect(view.clicks).toEqual([])
    view.advance(1)
    expect(view.clicks).toEqual([{ sentence: "first", x: 50, y: 50 }])
  })

  test.each(["page", "resource"])(
    "does not pair across a changed %s even before its event arrives",
    (boundary) => {
      const view = setup()
      view.tap("first")
      view.advance(60)
      if (boundary === "page") view.scene.scrollX = 800
      else view.scene.location = new URL("https://reader.test/pub/next.xhtml")
      view.tap("first", 51)
      view.advance(350)
      expect(view.seeks).toEqual([])
      expect(view.clicks).toEqual([{ sentence: "first", x: 51, y: 50 }])
    },
  )

  test("clears a pending tap when leaving a cached resource", () => {
    const view = setup()
    view.tap("first")
    view.scene.window.dispatchEvent(new Event("pagehide"))
    view.advance(60)
    view.tap("first", 51)
    view.advance(350)
    expect(view.seeks).toEqual([])
    expect(view.clicks).toEqual([{ sentence: "first", x: 51, y: 50 }])
  })

  test.each(["touchmove", "touchcancel", "selectionchange", "long press"])(
    "%s cancels a pending tap without consuming the active gesture",
    (gesture) => {
      const view = setup()
      view.tap("first")
      view.advance(60)
      view.start()
      if (gesture === "selectionchange") {
        view.selection.isCollapsed = false
        view.scene.document.dispatchEvent(new Event(gesture))
        view.selection.isCollapsed = true
      } else if (gesture === "long press") {
        view.advance(351)
      } else {
        view.scene.window.dispatchEvent(new Event(gesture))
      }
      expect(view.end("first")).toBe(false)
      view.tap("first", 53)
      view.advance(350)
      expect(view.seeks).toEqual([])
      expect(view.clicks).toEqual([{ sentence: "first", x: 53, y: 50 }])
    },
  )

  test("an emitted gesture cannot be confirmed on a changed page or another WebView", () => {
    const view = setup()
    view.tap("first")
    view.advance(60)
    view.tap("first")
    const [seek] = view.seeks
    assert.ok(seek)
    const { token } = seek
    expect(view.confirm(token)).toBe(true)
    expect(reader(script, "/pub/next.xhtml").confirm(token)).toBe(false)
    view.scene.scrollY = 600
    expect(view.confirm(token)).toBe(false)
    view.scene.window.dispatchEvent(new Event("scroll"))
    view.scene.scrollY = 0
    expect(view.confirm(token)).toBe(false)
  })
})
