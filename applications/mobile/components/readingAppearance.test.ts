import { expect, it } from "vitest"

import { defaultPreferences } from "@/database/preferencesTypes"

import {
  appearance,
  appearanceSheetBounds,
  builtInPreset,
  overridesFor,
  readerStyle,
} from "./readingAppearance"

it("opens at one third on phones and tablets with room to resize both ways", () => {
  for (const [height, inset] of [
    [1371, 48],
    [857, 24],
    [812, 24],
    [640, 24],
    [320, 24],
  ] as const) {
    const { min, initial, max } = appearanceSheetBounds(height, inset)
    expect(initial).toBe(Math.floor(height / 3))
    expect(min).toBeLessThan(initial)
    expect(min - inset).toBeGreaterThanOrEqual(28 + 48)
    expect(max).toBeGreaterThan(initial)
    expect(max).toBeLessThanOrEqual(height / 2)
  }
})

it("a linked width stays symmetric if just one side previously matched the defaults", () => {
  const defaults = {
    ...defaultPreferences,
    layout: {
      ...defaultPreferences.layout,
      linked: false,
      marginLeft: 12,
      marginRight: 32,
    },
  }
  const values = overridesFor(
    appearance(defaults, { layout: { linked: true, marginRight: 12 } }),
    appearance(defaults),
  )
  const updated = {
    ...defaults,
    layout: { ...defaults.layout, marginLeft: 20 },
  }
  expect(appearance(updated, values).layout).toMatchObject({
    linked: true,
    marginLeft: 12,
    marginRight: 12,
  })
  expect(
    appearance(
      updated,
      overridesFor(appearance(defaults), appearance(defaults)),
    ).layout,
  ).toMatchObject({ linked: false, marginLeft: 20, marginRight: 32 })
})

it("restores paged reading and full width from a legacy preset even after scroll becomes the default", () => {
  const legacy = appearance({
    ...defaultPreferences,
    layout: {
      margins: { horizontal: 1, vertical: 1 },
      columns: "auto",
      animation: true,
    },
  })
  const next = {
    ...defaultPreferences,
    layout: {
      ...defaultPreferences.layout,
      scroll: true,
      marginLeft: 18,
      marginRight: 18,
    },
  }
  const restored = appearance(next, overridesFor(legacy, appearance(next)))
  expect(restored.layout).toMatchObject({
    scroll: false,
    marginLeft: 0,
    marginRight: 0,
  })
})

it("changing line height and focus leaves the font, intensity and independent margins inherited", () => {
  const base = appearance(defaultPreferences)
  const overrides = overridesFor(
    appearance(defaultPreferences, {
      typography: { lineHeight: 1.61 },
      readaloudOptions: { focus: 0.23 },
    }),
    base,
  )
  const updated = appearance(
    {
      ...defaultPreferences,
      layout: { ...base.layout, marginLeft: 21, marginRight: 9 },
      typography: { ...base.typography, fontFamily: "Alegreya" },
      readaloudOptions: { ...base.readaloudOptions, intensity: 0.33 },
    },
    overrides,
  )
  expect(updated.typography).toMatchObject({
    fontFamily: "Alegreya",
    lineHeight: 1.61,
  })
  expect(updated.readaloudOptions).toMatchObject({
    focus: 0.23,
    intensity: 0.33,
  })
  expect(updated.layout).toMatchObject({ marginLeft: 21, marginRight: 9 })
})

it("reset drops old color and style overrides and never promotes player speed or footer choices", () => {
  const base = appearance(defaultPreferences)
  const previous = appearance(defaultPreferences, {
    audio: { speed: 2 },
    detailView: { mode: "audio", scope: "chapter" },
    readaloudColor: "#ff1234",
    readaloudDecoratorStyle: "none",
  })
  const reset = overridesFor(
    {
      ...previous,
      readaloudColor: base.readaloudColor,
      readaloudDecoratorStyle: base.readaloudDecoratorStyle,
    },
    base,
  )
  const restored = appearance(
    {
      ...defaultPreferences,
      readaloudColor: "#342abc",
      readaloudDecoratorStyle: "underline",
    },
    reset,
  )
  expect(restored.readaloudColor).toBe("#342abc")
  expect(restored.readaloudDecoratorStyle).toBe("underline")
  expect(restored).not.toHaveProperty("audio")
  expect(restored).not.toHaveProperty("detailView")
})

it("a phone or scrolling temporarily collapses two columns without losing the tablet choice", () => {
  const page = appearance(defaultPreferences, { layout: { columns: 2 } })
  expect(JSON.parse(readerStyle(page, 390))).toMatchObject({ columns: "1" })
  expect(JSON.parse(readerStyle(page, 900))).toMatchObject({ columns: "2" })
  const scroll = appearance(defaultPreferences, {
    layout: { columns: 2, scroll: true },
  })
  expect(JSON.parse(readerStyle(scroll, 900))).toMatchObject({ columns: "1" })
})

it("a read-along preset restores a visible paused cue without changing scroll mode or theme", () => {
  const page = appearance(
    { ...defaultPreferences, darkMode: true },
    {
      layout: { scroll: true },
      readaloudOptions: { keepPaused: false },
      readaloudDecoratorStyle: "none",
    },
  )
  const next = builtInPreset("Read-along", page)
  expect(next.layout.scroll).toBe(true)
  expect(next.readaloudOptions.keepPaused).toBe(true)
  expect(next.readaloudDecoratorStyle).toBe("highlight")
  expect(next).not.toHaveProperty("darkMode")
})
