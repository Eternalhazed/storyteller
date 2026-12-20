import { dequal } from "dequal"

import {
  type BookPreferences,
  type Preferences,
  defaultPreferences,
} from "@/database/preferencesTypes"

export type Appearance = Pick<
  Preferences,
  keyof Preferences & keyof BookPreferences
> & { layout: Required<Preferences["layout"]> }
export type Overrides = Pick<BookPreferences, keyof Appearance>

export const narrationColors = {
  "Sea glass": "#167f79",
  Sage: "#57843a",
  "Mist blue": "#3478ca",
  Honey: "#de940e",
  Lavender: "#8861c4",
  Rose: "#c84c70",
}

export function appearance(
  defaults: Preferences,
  book?: BookPreferences,
): Appearance {
  const layout = {
    linked: true,
    marginTop: defaults.floatingToolbar ? 0 : 24,
    marginBottom: 0,
    marginLeft: 0,
    marginRight: 0,
    scroll: false,
    ...defaults.layout,
    ...book?.layout,
  }
  // Older books can override just one side, even when the default is linked.
  layout.linked = layout.marginLeft === layout.marginRight && layout.linked
  return {
    typography: {
      paragraphSpacing: 0.5,
      paragraphIndent: null,
      letterSpacing: 0,
      wordSpacing: 0,
      hyphens: "auto",
      ...defaults.typography,
      ...book?.typography,
    },
    layout,
    readaloudColor: book?.readaloudColor ?? defaults.readaloudColor,
    readaloudDecoratorStyle:
      book?.readaloudDecoratorStyle ??
      defaults.readaloudDecoratorStyle ??
      "highlight",
    readaloudOptions: {
      ...defaultPreferences.readaloudOptions,
      ...defaults.readaloudOptions,
      ...book?.readaloudOptions,
    },
  }
}

// Only store exceptions. An absent scalar is a delete; nested settings are
// replaced as a unit so resetting a field really restores inheritance.
export function overridesFor(
  current: Appearance,
  defaults: Appearance,
): Overrides {
  const changed = <T extends object>(fields: T, base: T) => {
    const delta: Partial<T> = {}
    for (const key of Object.keys(fields) as (keyof T)[]) {
      if (!dequal(fields[key], base[key])) delta[key] = fields[key]
    }
    return delta
  }
  const layout = changed(current.layout, defaults.layout)
  if (
    current.layout.linked &&
    (layout.linked ||
      layout.marginLeft !== undefined ||
      layout.marginRight !== undefined)
  ) {
    layout.linked = true
    layout.marginLeft = current.layout.marginLeft
    layout.marginRight = current.layout.marginRight
  }
  return {
    typography: changed(current.typography, defaults.typography),
    layout,
    readaloudOptions: changed(
      current.readaloudOptions,
      defaults.readaloudOptions,
    ),
    ...(current.readaloudColor !== defaults.readaloudColor && {
      readaloudColor: current.readaloudColor,
    }),
    ...(current.readaloudDecoratorStyle !==
      defaults.readaloudDecoratorStyle && {
      readaloudDecoratorStyle: current.readaloudDecoratorStyle,
    }),
  }
}

export const presets = {
  "Read-along": {
    fontFamily: "Charis SIL",
    scale: 1.15,
    lineHeight: 1.5,
    paragraphIndent: 1,
    paragraphSpacing: 0.1,
    alignment: "left",
  },
  Paperback: {
    fontFamily: "Literata",
    scale: 1.1,
    lineHeight: 1.35,
    paragraphIndent: 1.25,
    paragraphSpacing: 0,
    alignment: "justify",
  },
  Relaxed: {
    fontFamily: "Merriweather",
    scale: 1.2,
    lineHeight: 1.6,
    paragraphIndent: 0,
    paragraphSpacing: 0.65,
    alignment: "left",
  },
} as const

export function builtInPreset(
  name: keyof typeof presets,
  current: Appearance,
): Appearance {
  const base = appearance(defaultPreferences)
  return {
    ...base,
    typography: { ...base.typography, ...presets[name] },
    layout: {
      ...current.layout,
      marginLeft: 12,
      marginRight: 12,
      marginTop: 8,
      marginBottom: 8,
      linked: true,
      columns: "auto",
    },
  }
}

export function appearanceSheetBounds(height: number, bottomInset: number) {
  const initial = Math.floor(height / 3)
  // Allow at least one control below the grip and tabs, even over system buttons.
  const minimum = Math.max(
    height * 0.15,
    bottomInset + (height < 550 ? 80 : 136),
  )
  return {
    initial,
    min: Math.min(initial, Math.ceil(minimum)),
    max: Math.floor(height / 2),
  }
}

export function readerStyle(
  { typography, layout, readaloudOptions }: Appearance,
  width: number,
  sheetTop?: number,
) {
  return JSON.stringify({
    sheetTop,
    paragraphSpacing: typography.paragraphSpacing,
    paragraphIndent: typography.paragraphIndent,
    letterSpacing: typography.letterSpacing,
    wordSpacing: typography.wordSpacing,
    hyphens: typography.hyphens,
    columns:
      layout.scroll || (layout.columns === 2 && width < 600)
        ? "1"
        : String(layout.columns),
    ...readaloudOptions,
  })
}
