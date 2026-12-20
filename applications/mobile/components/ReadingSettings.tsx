import { skipToken } from "@reduxjs/toolkit/query"
import { dequal } from "dequal"
import { Link } from "expo-router"
import { Check, ChevronDown, ChevronUp } from "lucide-react-native"
import { useState } from "react"
import {
  Alert,
  Platform,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
} from "react-native"
import { useUniwind } from "uniwind"

import { Switch } from "@/components/ui/switch"
import {
  type Preferences,
  defaultPreferences,
} from "@/database/preferencesTypes"
import { useAccountPreference } from "@/hooks/useAccountPreference"
import { useAppearanceEditor } from "@/hooks/useAppearanceEditor"
import { cn } from "@/lib/utils"
import {
  useGetBookPreferencesQuery,
  useGetGlobalPreferencesQuery,
  useUpdateGlobalPreferenceMutation,
} from "@/store/localApi"
import { type UUID } from "@/uuid"

import { ColorPickerDialog } from "./ColorPickerDialog"
import { LoadingView } from "./LoadingView"
import { Choices, More, ReadingSlider, Reset, Toggle } from "./ReadingControls"
import {
  type Appearance,
  appearance,
  builtInPreset,
  narrationColors,
  presets,
} from "./readingAppearance"
import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
import { Text } from "./ui/text"

type Props = {
  bookUuid?: UUID
}

const readerFonts: Record<string, string> = {
  Literata: Platform.OS === "ios" ? "Literata-Medium" : "Literata_500Medium",
  "Source Serif 4": "SourceSerif4-Regular",
  Lora: "Lora-Regular",
  "EB Garamond": "EBGaramond-Regular",
  "Crimson Pro": "CrimsonPro-Regular",
  "Libre Baskerville": "LibreBaskerville-Regular",
  Merriweather: "Merriweather-Regular",
  Alegreya: "Alegreya-Regular",
  "Charis SIL": Platform.OS === "ios" ? "CharisSIL" : "CharisSIL-Regular",
  "Source Sans 3": "SourceSans3-Regular",
  "Noto Sans": "NotoSans-Regular",
  Lexend: "Lexend-Regular",
  "IBM Plex Sans": "IBMPlexSans-Regular",
  "Atkinson Hyperlegible": "AtkinsonHyperlegible-Regular",
  OpenDyslexic: "OpenDyslexic-Regular",
}
const fontNames = Object.keys(readerFonts)
const sections = ["Typography", "Theme", "Layout", "Narration"] as const
const shortTabs = {
  Typography: "Text",
  Theme: "Theme",
  Layout: "Layout",
  Narration: "Audio",
}

function previewFamily(name: string) {
  return Object.hasOwn(readerFonts, name) ? readerFonts[name] : name
}

function FontPicker({
  selected,
  custom,
  onSelect,
}: {
  selected: string
  custom: Preferences["customFonts"]
  onSelect: (name: string) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Font family, ${selected}`}
        accessibilityState={{ expanded: open }}
        className="border-border min-h-12 flex-row items-center justify-between gap-3 rounded-lg border px-3 active:opacity-70"
        onPress={() => setOpen(!open)}
      >
        <Text>Font family</Text>
        <Text
          className="shrink"
          style={{ fontFamily: previewFamily(selected) }}
        >
          {selected}
        </Text>
        <Icon as={open ? ChevronUp : ChevronDown} size={17} />
      </Pressable>
      {open && (
        <View className="flex-row flex-wrap">
          {[...new Set([...fontNames, ...custom.map((font) => font.name)])].map(
            (name) => (
              <Pressable
                key={name}
                accessibilityRole="radio"
                accessibilityLabel={name}
                accessibilityState={{ checked: selected === name }}
                className="border-border w-full gap-1 border-b px-2 py-3 active:opacity-70 sm:w-1/2"
                onPress={() => {
                  onSelect(name)
                  setOpen(false)
                }}
              >
                <View className="flex-row items-center gap-2">
                  <Text className="text-foreground/75 shrink text-sm">
                    {name}
                  </Text>
                  {selected === name && <Icon as={Check} size={16} />}
                </View>
                <Text
                  style={{ fontFamily: previewFamily(name) }}
                  className="text-lg"
                >
                  At 6:30, morning light fell across the open sea.
                </Text>
              </Pressable>
            ),
          )}
        </View>
      )}
    </View>
  )
}

const field = "flex-row flex-wrap items-center gap-x-4 gap-y-1"
const pair = "gap-1 sm:flex-row sm:gap-5"
const widthChoices = { Wide: 0, Balanced: 12, Narrow: 32 } as const
const hyphens = { Auto: "auto", On: "on", Off: "off" } as const
const cues = {
  "Soft highlight": "highlight",
  Underline: "underline",
  None: "none",
} as const
const columns = { Auto: "auto", One: 1, Two: 2 } as const
function selected<T extends string, V>(options: Record<T, V>, value: V) {
  return (
    (Object.keys(options) as T[]).find((key) => options[key] === value) ?? null
  )
}
const action = "min-h-12 px-1 sm:min-h-12"

export function ReadingSettings({ bookUuid }: Props) {
  const { theme } = useUniwind()
  const [customParagraph, setCustomParagraph] = useState(false)
  const [section, setSection] =
    useState<(typeof sections)[number]>("Typography")
  const { data: defaults, isError: defaultsError } =
    useGetGlobalPreferencesQuery()
  const { currentData: book, isError: bookError } = useGetBookPreferencesQuery(
    bookUuid ? { uuid: bookUuid } : skipToken,
  )
  const [updateGlobalPreference, globalUpdate] =
    useUpdateGlobalPreferenceMutation()
  const { change, promote, saving } = useAppearanceEditor(bookUuid)
  const personal = useAccountPreference<Appearance | null>(
    "reading-preset",
    null,
  )
  const { width, fontScale, height } = useWindowDimensions()
  const roomForLabels = width / fontScale >= 400

  if (defaultsError || bookError) {
    return <Text role="alert">Could not load reading settings.</Text>
  }
  if (!defaults || (bookUuid && !book)) return <LoadingView />

  const current = appearance(defaults, book)
  const base = appearance(bookUuid ? defaults : defaultPreferences)
  const {
    typography,
    layout,
    readaloudOptions: cue,
    readaloudDecoratorStyle: decorator,
    readaloudColor: highlightColor,
  } = current
  const { fontFamily } = typography
  const linked = layout.linked ?? layout.marginLeft === layout.marginRight
  const focus = cue.focus > 0
  const paragraph = customParagraph
    ? "Custom"
    : typography.paragraphIndent === 1.25 && typography.paragraphSpacing === 0
      ? "Traditional"
      : typography.paragraphIndent === 0 && typography.paragraphSpacing === 0.65
        ? "Modern"
        : "Custom"
  const previewFont = previewFamily(fontFamily)
  const followsDevice = defaults.darkMode === "auto"
  const dark = followsDevice ? theme === "dark" : defaults.darkMode === true
  const activeTheme = dark ? defaults.darkTheme : defaults.lightTheme
  const canSetDefaults = !dequal(current, base)
  function apply(patch: Partial<Appearance>) {
    change((latest) => ({ ...latest, ...patch }))
  }
  function type(patch: Partial<Appearance["typography"]>) {
    change((latest) => ({
      ...latest,
      typography: { ...latest.typography, ...patch },
    }))
  }
  function page(patch: Partial<Appearance["layout"]>) {
    change((latest) => ({ ...latest, layout: { ...latest.layout, ...patch } }))
  }
  function narration(patch: Partial<Appearance["readaloudOptions"]>) {
    change((latest) => ({
      ...latest,
      readaloudOptions: { ...latest.readaloudOptions, ...patch },
    }))
  }
  function resetSides() {
    const { marginLeft, marginRight, linked } = base.layout
    page({ marginLeft, marginRight, linked })
  }
  function savePreset() {
    function save() {
      void personal
        .setValue(current)
        .catch(() =>
          Alert.alert(
            "Couldn’t save preset",
            "Check device storage and try again.",
          ),
        )
    }
    if (!personal.value) save()
    else
      Alert.alert(
        "Replace My preset?",
        "Your current typography, layout and narration will replace the saved preset.",
        [
          { text: "Cancel", style: "cancel" },
          { text: "Replace", onPress: save },
        ],
      )
  }
  const controls = (
    <View className={bookUuid ? "gap-1" : "gap-3"}>
      {section === "Theme" && (
        <>
          <View className="flex-row flex-wrap items-center gap-x-3">
            <Text variant="h4">Theme</Text>
            {bookUuid && (
              <Text className="text-foreground/75 text-sm">All books</Text>
            )}
            <Link href="/custom-theme" asChild>
              <Button
                accessibilityLabel="Manage custom themes"
                size="flex"
                variant="link"
                className={action}
              >
                <Text>Manage themes</Text>
              </Button>
            </Link>
          </View>
          <View className="flex-row flex-wrap gap-2">
            {defaults.colorThemes.map(
              ({ name, isDark, background, foreground }) => {
                const selected = activeTheme === name
                const preference = isDark ? "darkTheme" : "lightTheme"
                return (
                  <Pressable
                    key={name}
                    accessibilityRole="button"
                    accessibilityLabel={`${name}, ${isDark ? "dark" : "light"} theme`}
                    accessibilityHint={
                      followsDevice
                        ? "Stops following the device theme"
                        : undefined
                    }
                    accessibilityState={{ selected }}
                    className={cn(
                      "xs:basis-[21%] min-h-16 basis-[45%] grow justify-center gap-1 rounded-lg border-2 px-2 py-2 active:opacity-75",
                      selected ? "border-primary" : "border-border",
                    )}
                    style={{ backgroundColor: background }}
                    onPress={() => {
                      if (defaults[preference] !== name) {
                        updateGlobalPreference({
                          name: preference,
                          value: name,
                        })
                      }
                      if (defaults.darkMode !== isDark) {
                        updateGlobalPreference({
                          name: "darkMode",
                          value: isDark,
                        })
                      }
                    }}
                  >
                    <View className="flex-row items-center justify-between">
                      <Text
                        className="text-xl"
                        maxFontSizeMultiplier={1.25}
                        style={{ color: foreground, fontFamily: previewFont }}
                      >
                        Aa
                      </Text>
                      {selected && <Check size={16} color={foreground} />}
                    </View>
                    <Text
                      className="text-sm font-medium"
                      style={{ color: foreground }}
                    >
                      {name}
                    </Text>
                  </Pressable>
                )
              },
            )}
          </View>
          <View className={cn(field, "min-h-12 py-1")}>
            <Text>Follow device theme</Text>
            <Switch
              accessibilityLabel="Follow device theme"
              checked={followsDevice}
              onCheckedChange={(checked) =>
                updateGlobalPreference({
                  name: "darkMode",
                  value: checked ? "auto" : dark,
                })
              }
            />
          </View>
          {followsDevice && (
            <Text className="text-foreground/75 mb-2 text-sm">
              Light: {defaults.lightTheme} · Dark: {defaults.darkTheme}
            </Text>
          )}
        </>
      )}
      {section === "Typography" && (
        <>
          <View className="flex-row items-start gap-1">
            <View className="flex-1">
              <FontPicker
                selected={fontFamily}
                custom={defaults.customFonts}
                onSelect={(name) => type({ fontFamily: name })}
              />
            </View>
            <Reset
              label="Font family"
              onPress={() => type({ fontFamily: base.typography.fontFamily })}
            />
          </View>
          <View className={pair}>
            <View className="sm:flex-1">
              <ReadingSlider
                label="Font size"
                unit="%"
                min={70}
                max={300}
                value={Math.round(typography.scale * 100)}
                reset={Math.round(base.typography.scale * 100)}
                onChange={(value) => type({ scale: value / 100 })}
              />
            </View>
            <View className="sm:flex-1">
              <ReadingSlider
                label="Line height"
                unit="×"
                min={1}
                max={2.5}
                step={0.01}
                value={typography.lineHeight}
                reset={base.typography.lineHeight}
                onChange={(lineHeight) => type({ lineHeight })}
              />
            </View>
          </View>
          <View className="flex-row flex-wrap gap-x-5">
            <More label="Reading presets">
              <Text className="text-muted-foreground text-sm">
                Apply typography, layout and narration together. Your theme
                stays the same.
              </Text>
              <View className="flex-row flex-wrap gap-2">
                {(Object.keys(presets) as (keyof typeof presets)[]).map(
                  (name) => (
                    <Button
                      key={name}
                      size="flex"
                      variant="outline"
                      className="min-h-12 grow px-3"
                      onPress={() => {
                        setCustomParagraph(false)
                        change((latest) => builtInPreset(name, latest))
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: previewFamily(presets[name].fontFamily),
                        }}
                      >
                        {name}
                      </Text>
                    </Button>
                  ),
                )}
                {personal.value && (
                  <Button
                    size="flex"
                    variant="outline"
                    className="min-h-12 grow px-3"
                    onPress={() => {
                      if (!personal.value) return
                      const name = personal.value.typography.fontFamily
                      if (
                        !fontNames.includes(name) &&
                        !defaults.customFonts.some((font) => font.name === name)
                      ) {
                        Alert.alert(
                          "Font unavailable",
                          `Import ${name} before applying this preset.`,
                        )
                        return
                      }
                      setCustomParagraph(false)
                      apply(appearance(defaults, personal.value))
                    }}
                  >
                    <Text>My preset</Text>
                  </Button>
                )}
              </View>
              <Button
                variant="link"
                size="flex"
                disabled={!personal.ready || personal.loadFailed}
                className={action}
                onPress={savePreset}
              >
                <Text>
                  {personal.loadFailed
                    ? "Couldn’t load My preset. Reopen to retry."
                    : personal.value
                      ? "Replace My preset"
                      : "Save as My preset"}
                </Text>
              </Button>
            </More>
            <More label="Advanced spacing">
              <View className={pair}>
                <View className="sm:flex-1">
                  <ReadingSlider
                    label="Letter spacing"
                    unit=" em"
                    max={0.2}
                    step={0.01}
                    value={typography.letterSpacing ?? 0}
                    reset={base.typography.letterSpacing ?? 0}
                    onChange={(letterSpacing) => type({ letterSpacing })}
                  />
                </View>
                <View className="sm:flex-1">
                  <ReadingSlider
                    label="Word spacing"
                    unit=" em"
                    max={0.5}
                    step={0.01}
                    value={typography.wordSpacing ?? 0}
                    reset={base.typography.wordSpacing ?? 0}
                    onChange={(wordSpacing) => type({ wordSpacing })}
                  />
                </View>
              </View>
            </More>
          </View>
          <Choices
            label="Paragraph style"
            choices={["Traditional", "Modern", "Custom"] as const}
            value={paragraph}
            onReset={() => {
              setCustomParagraph(false)
              type({
                paragraphIndent: base.typography.paragraphIndent ?? null,
                paragraphSpacing: base.typography.paragraphSpacing ?? 0.5,
              })
            }}
            onChange={(style) => {
              if (style === "Traditional")
                type({ paragraphIndent: 1.25, paragraphSpacing: 0 })
              if (style === "Modern")
                type({ paragraphIndent: 0, paragraphSpacing: 0.65 })
              setCustomParagraph(style === "Custom")
            }}
          />
          {paragraph === "Custom" && (
            <View className={pair}>
              <View className="sm:flex-1">
                <ReadingSlider
                  label="First-line indent"
                  displayValue={
                    typography.paragraphIndent == null
                      ? "Book default"
                      : undefined
                  }
                  unit=" em"
                  max={3}
                  step={0.05}
                  value={typography.paragraphIndent ?? 0}
                  reset={() =>
                    type({
                      paragraphIndent: base.typography.paragraphIndent ?? null,
                    })
                  }
                  onChange={(paragraphIndent) => type({ paragraphIndent })}
                />
              </View>
              <View className="sm:flex-1">
                <ReadingSlider
                  label="Paragraph gap"
                  unit=" em"
                  max={2}
                  step={0.05}
                  value={typography.paragraphSpacing ?? 0.5}
                  reset={base.typography.paragraphSpacing ?? 0.5}
                  onChange={(paragraphSpacing) => type({ paragraphSpacing })}
                />
              </View>
            </View>
          )}
          <View className={field}>
            <Link href="custom-fonts" asChild>
              <Button
                accessibilityLabel="Manage custom fonts"
                size="flex"
                variant="link"
                className={action}
              >
                <Text>Manage fonts</Text>
              </Button>
            </Link>
            <Button
              size="flex"
              variant="link"
              className={action}
              onPress={() => {
                setCustomParagraph(false)
                apply({ typography: base.typography })
              }}
            >
              <Text>Reset typography</Text>
            </Button>
          </View>
        </>
      )}
      {section === "Layout" && (
        <>
          <Choices
            label="Reader layout"
            choices={["Page", "Scroll"] as const}
            value={layout.scroll ? "Scroll" : "Page"}
            onReset={() => page({ scroll: base.layout.scroll ?? false })}
            onChange={(mode) => page({ scroll: mode === "Scroll" })}
          />
          {!layout.scroll && width >= 600 && (
            <Choices
              label="Columns"
              choices={["Auto", "One", "Two"] as const}
              value={selected(columns, layout.columns)}
              onChange={(choice) => page({ columns: columns[choice] })}
              onReset={() => page({ columns: base.layout.columns })}
            />
          )}
          <Choices
            label="Text alignment"
            choices={["Left", "Justify"] as const}
            value={typography.alignment === "left" ? "Left" : "Justify"}
            onChange={(choice) =>
              type({ alignment: choice === "Left" ? "left" : "justify" })
            }
            onReset={() => type({ alignment: base.typography.alignment })}
          />
          <Choices
            label="Hyphenation"
            choices={["Auto", "On", "Off"] as const}
            value={selected(hyphens, typography.hyphens)}
            onChange={(choice) => type({ hyphens: hyphens[choice] })}
            onReset={() => type({ hyphens: base.typography.hyphens ?? "auto" })}
          />
          <Choices
            label="Text width"
            onReset={resetSides}
            choices={["Wide", "Balanced", "Narrow"] as const}
            value={linked ? selected(widthChoices, layout.marginLeft) : null}
            onChange={(choice) =>
              page({
                linked: true,
                marginLeft: widthChoices[choice],
                marginRight: widthChoices[choice],
              })
            }
          />
          <Toggle
            label="Link side margins"
            value={linked}
            onChange={(value) =>
              page({
                linked: value,
                ...(value && { marginRight: layout.marginLeft ?? 0 }),
              })
            }
          />
          {linked ? (
            <ReadingSlider
              label="Side margins"
              max={50}
              value={layout.marginLeft ?? 0}
              onChange={(value) =>
                page({ marginLeft: value, marginRight: value })
              }
              reset={resetSides}
            />
          ) : (
            <View className={pair}>
              <View className="sm:flex-1">
                <ReadingSlider
                  label="Left margin"
                  max={50}
                  value={layout.marginLeft ?? 0}
                  reset={base.layout.marginLeft ?? 0}
                  onChange={(marginLeft) => page({ marginLeft })}
                />
              </View>
              <View className="sm:flex-1">
                <ReadingSlider
                  label="Right margin"
                  max={50}
                  value={layout.marginRight ?? 0}
                  reset={base.layout.marginRight ?? 0}
                  onChange={(marginRight) => page({ marginRight })}
                />
              </View>
            </View>
          )}
          <More label="Vertical margins">
            <View className={pair}>
              <View className="sm:flex-1">
                <ReadingSlider
                  label="Top margin"
                  max={50}
                  value={layout.marginTop ?? 0}
                  reset={base.layout.marginTop ?? 0}
                  onChange={(marginTop) => page({ marginTop })}
                />
              </View>
              <View className="sm:flex-1">
                <ReadingSlider
                  label="Bottom margin"
                  max={50}
                  value={layout.marginBottom ?? 0}
                  reset={base.layout.marginBottom ?? 0}
                  onChange={(marginBottom) => page({ marginBottom })}
                />
              </View>
            </View>
          </More>
          <Toggle
            label="Floating toolbars · All books"
            value={defaults.floatingToolbar}
            onChange={(value) =>
              updateGlobalPreference({ name: "floatingToolbar", value })
            }
          />
          <Button
            variant="link"
            size="flex"
            className={action}
            onPress={() =>
              apply({
                layout: base.layout,
                typography: {
                  ...typography,
                  alignment: base.typography.alignment,
                  hyphens: base.typography.hyphens ?? "auto",
                },
              })
            }
          >
            <Text>Reset layout</Text>
          </Button>
        </>
      )}
      {section === "Narration" && (
        <>
          <Choices
            label="Spoken sentence"
            choices={["Soft highlight", "Underline", "None"] as const}
            value={selected(cues, decorator)}
            onChange={(choice) =>
              apply({ readaloudDecoratorStyle: cues[choice] })
            }
            onReset={() =>
              apply({ readaloudDecoratorStyle: base.readaloudDecoratorStyle })
            }
          />
          {decorator !== "none" && (
            <View className="flex-row flex-wrap items-center gap-x-1">
              <Text className="w-36">Highlight color</Text>
              <Reset
                label="Highlight color"
                onPress={() => apply({ readaloudColor: base.readaloudColor })}
              />
              <View className="flex-row flex-wrap items-center sm:gap-1">
                {Object.entries(narrationColors).map(([name, color]) => (
                  <Pressable
                    key={name}
                    accessibilityLabel={name}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: color === highlightColor }}
                    className="min-h-12 min-w-12 items-center justify-center"
                    onPress={() => apply({ readaloudColor: color })}
                  >
                    <View
                      className={cn(
                        "h-11 w-11 items-center justify-center rounded-full border-2 border-transparent",
                        color === highlightColor && "border-foreground",
                      )}
                    >
                      <View
                        className="h-8 w-8 rounded-full"
                        style={{ backgroundColor: color }}
                      />
                    </View>
                  </Pressable>
                ))}
              </View>
              <ColorPickerDialog
                key={highlightColor}
                initialValue={highlightColor}
                onSave={(readaloudColor) => apply({ readaloudColor })}
              />
            </View>
          )}
          {decorator === "highlight" && (
            <ReadingSlider
              label="Highlight intensity"
              unit="%"
              min={5}
              max={60}
              value={cue.intensity * 100}
              reset={base.readaloudOptions.intensity * 100}
              onChange={(value) => narration({ intensity: value / 100 })}
            />
          )}
          <View className={pair}>
            <View className="sm:flex-1">
              <Toggle
                label="Gentle focus"
                value={focus}
                onChange={(enabled) => narration({ focus: enabled ? 0.22 : 0 })}
              />
            </View>
            {decorator !== "none" && (
              <View className="sm:flex-1">
                <Toggle
                  label="Keep sentence highlighted when paused"
                  value={cue.keepPaused}
                  onChange={(keepPaused) => narration({ keepPaused })}
                />
              </View>
            )}
          </View>
          {focus && (
            <>
              <Text className="text-muted-foreground text-sm">
                Soften surrounding text while playing. Contrast is protected on
                light and dark pages.
              </Text>
              <ReadingSlider
                label="Focus strength"
                unit="%"
                min={1}
                max={50}
                value={cue.focus * 100}
                reset={() => narration({ focus: base.readaloudOptions.focus })}
                onChange={(value) => narration({ focus: value / 100 })}
              />
            </>
          )}
          <Button
            variant="link"
            size="flex"
            className={action}
            onPress={() =>
              apply({
                readaloudOptions: base.readaloudOptions,
                readaloudColor: base.readaloudColor,
                readaloudDecoratorStyle: base.readaloudDecoratorStyle,
              })
            }
          >
            <Text>Reset narration</Text>
          </Button>
        </>
      )}
      {bookUuid && section !== "Theme" && (
        <View className="items-start gap-2 pt-1">
          <Text className="text-foreground/75 text-sm">
            Use this book’s typography, page layout and narration as defaults
            for other books. Their own settings will stay in place.
          </Text>
          <Button
            size="flex"
            variant="outline"
            className="min-h-12 sm:min-h-12"
            disabled={!canSetDefaults || saving}
            onPress={() => promote(current)}
          >
            <Text>Set as defaults</Text>
          </Button>
        </View>
      )}
      {globalUpdate.isError && (
        <Text role="alert" className="text-destructive mt-2">
          Could not save reading settings. Please try again.
        </Text>
      )}
    </View>
  )

  const tabs = (
    <View
      className="border-border flex-row border-b"
      accessibilityRole="tablist"
    >
      {sections.map((name) => (
        <Pressable
          key={name}
          accessibilityRole="tab"
          accessibilityLabel={name}
          accessibilityState={{ selected: section === name }}
          onPress={() => setSection(name)}
          className={cn(
            "min-h-12 flex-1 items-center justify-center border-b-2 py-1 active:opacity-70",
            section === name ? "border-primary" : "border-transparent",
          )}
        >
          <Text
            maxFontSizeMultiplier={1.25}
            className={cn(
              "self-stretch text-center text-sm",
              section === name ? "font-semibold" : "text-foreground/75",
            )}
          >
            {roomForLabels ? name : shortTabs[name]}
          </Text>
        </Pressable>
      ))}
    </View>
  )
  // Let the tabs scroll out of the way on short landscape phones.
  const scrollTabs = bookUuid && height < 550
  return (
    <View className={cn("w-full", bookUuid ? "flex-1" : "gap-3")}>
      {!scrollTabs && tabs}
      {bookUuid ? (
        <ScrollView
          key={section}
          className="flex-1"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-1 pb-3 pt-1"
        >
          {scrollTabs && tabs}
          {controls}
        </ScrollView>
      ) : (
        controls
      )}
    </View>
  )
}
