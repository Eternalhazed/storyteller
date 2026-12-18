import { skipToken } from "@reduxjs/toolkit/query"
import { dequal } from "dequal"
import { Link } from "expo-router"
import { Check, ChevronDown } from "lucide-react-native"
import { useState } from "react"
import { Modal, Platform, Pressable, ScrollView, View } from "react-native"
import { useUniwind } from "uniwind"

import { Switch } from "@/components/ui/switch"
import {
  type BookPreferences,
  type Preferences,
  type ReadaloudDecoratorStyle,
  defaultPreferences,
} from "@/database/preferencesTypes"
import { formatNumber } from "@/formatting"
import { cn } from "@/lib/utils"
import {
  useGetBookPreferencesQuery,
  useGetGlobalPreferencesQuery,
  useSetBookPreferencesAsDefaultsMutation,
  useUpdateBookPreferenceMutation,
  useUpdateGlobalPreferenceMutation,
} from "@/store/localApi"
import { type UUID } from "@/uuid"

import { ColorPickerDialog } from "./ColorPickerDialog"
import { LoadingView } from "./LoadingView"
import { ButtonGroup, ButtonGroupButton } from "./ui/ButtonGroup"
import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
import { Slider } from "./ui/slider"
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
  const close = () => setOpen(false)
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Font family, ${selected}`}
        className="border-border min-h-12 flex-row items-center justify-between gap-3 rounded-lg border px-3 active:opacity-70"
        onPress={() => setOpen(true)}
      >
        <Text>Font family</Text>
        <Text
          className="shrink"
          style={{ fontFamily: previewFamily(selected) }}
        >
          {selected}
        </Text>
        <Icon as={ChevronDown} size={16} />
      </Pressable>
      {open && (
        <Modal
          transparent
          onRequestClose={close}
          supportedOrientations={["portrait", "landscape"]}
        >
          <View className="px-safe-or-4 py-safe-or-4 flex-1 justify-center bg-black/40">
            <Pressable
              className="absolute inset-0"
              accessible={false}
              onPress={close}
            />
            <View
              className="bg-background max-h-[90%] w-full max-w-2xl self-center rounded-xl px-4"
              accessibilityViewIsModal
            >
              <View className="flex-row items-center justify-between">
                <Text variant="h3">Font family</Text>
                <Button
                  variant="ghost"
                  size="flex"
                  className="min-h-12"
                  onPress={close}
                >
                  <Text>Cancel</Text>
                </Button>
              </View>
              <ScrollView className="shrink">
                {[
                  ...new Set([
                    ...fontNames,
                    ...custom.map((font) => font.name),
                  ]),
                ].map((name) => (
                  <Pressable
                    key={name}
                    accessibilityRole="radio"
                    accessibilityLabel={name}
                    accessibilityState={{ checked: selected === name }}
                    className="border-border gap-1 border-t py-3 active:opacity-70"
                    onPress={() => {
                      onSelect(name)
                      close()
                    }}
                  >
                    <View className="flex-row items-center gap-2">
                      <Text className="text-muted-foreground shrink text-sm">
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
                ))}
              </ScrollView>
            </View>
          </View>
        </Modal>
      )}
    </>
  )
}

function ReadingSlider({
  label,
  start,
  value,
  onChange,
  pixels = false,
}: {
  label: string
  start: number
  value: number
  onChange: (value: number) => void
  pixels?: boolean
}) {
  return (
    <View>
      <View className="flex-row flex-wrap items-baseline gap-x-3">
        <Text>{label}</Text>
        <Text className="text-foreground/75 text-sm tabular-nums">
          {pixels ? `${value} px` : `${formatNumber(value, 2)}×`}
        </Text>
      </View>
      <Slider
        accessibilityLabel={label}
        className="min-h-12 w-full"
        start={start}
        stop={pixels ? 50 : 2}
        step={pixels ? 1 : 0.05}
        value={value}
        onValueChange={(next) =>
          onChange(pixels ? Math.round(next) : Math.round(next * 100) / 100)
        }
      />
    </View>
  )
}

const field = "flex-row flex-wrap items-center gap-x-4 gap-y-1"
const segment = "min-h-12 px-3 sm:min-h-12"
const action = "min-h-12 px-1 sm:min-h-12"

export function ReadingSettings({ bookUuid }: Props) {
  const { theme } = useUniwind()
  const [section, setSection] =
    useState<(typeof sections)[number]>("Typography")
  const { data: defaults, isError: defaultsError } =
    useGetGlobalPreferencesQuery()
  const { currentData: book, isError: bookError } = useGetBookPreferencesQuery(
    bookUuid ? { uuid: bookUuid } : skipToken,
  )
  const [updateGlobalPreference, globalUpdate] =
    useUpdateGlobalPreferenceMutation()
  const [updateBookPreference, bookUpdate] = useUpdateBookPreferenceMutation()
  const [setBookPreferencesAsDefaults, setDefaults] =
    useSetBookPreferencesAsDefaultsMutation()

  if (defaultsError || bookError) {
    return <Text role="alert">Could not load reading settings.</Text>
  }
  if (!defaults || (bookUuid && !book)) return <LoadingView />

  const typography = { ...defaults.typography, ...book?.typography }
  const layout = { ...defaults.layout, ...book?.layout }
  const decorator =
    book?.readaloudDecoratorStyle ??
    defaults.readaloudDecoratorStyle ??
    defaultPreferences.readaloudDecoratorStyle
  const highlightColor = book?.readaloudColor ?? defaults.readaloudColor
  const { fontFamily } = typography
  const previewFont = previewFamily(fontFamily)
  const followsDevice = defaults.darkMode === "auto"
  const dark = followsDevice ? theme === "dark" : defaults.darkMode === true
  const activeTheme = dark ? defaults.darkTheme : defaults.lightTheme
  const canResetTypography = bookUuid
    ? !!book?.typography && Object.keys(book.typography).length > 0
    : !dequal(typography, defaultPreferences.typography)
  const canSetDefaults =
    !dequal(typography, defaults.typography) ||
    !dequal(layout, defaults.layout) ||
    decorator !== defaults.readaloudDecoratorStyle ||
    highlightColor !== defaults.readaloudColor

  function save<Name extends keyof BookPreferences & keyof Preferences>(
    name: Name,
    value: Preferences[Name],
  ) {
    if (bookUuid) {
      updateBookPreference({ bookUuid, name, value })
    } else {
      updateGlobalPreference({ name, value })
    }
  }

  const controls = (
    <View className="gap-3">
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
          <FontPicker
            selected={fontFamily}
            custom={defaults.customFonts}
            onSelect={(name) =>
              save("typography", { ...typography, fontFamily: name })
            }
          />
          <View className="gap-2 sm:flex-row sm:gap-6">
            <View className="sm:flex-1">
              <ReadingSlider
                label="Font size"
                start={0.7}
                value={typography.scale}
                onChange={(scale) =>
                  save("typography", { ...typography, scale })
                }
              />
            </View>
            <View className="sm:flex-1">
              <ReadingSlider
                label="Line height"
                start={1}
                value={typography.lineHeight}
                onChange={(lineHeight) =>
                  save("typography", { ...typography, lineHeight })
                }
              />
            </View>
          </View>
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
              accessibilityLabel={
                bookUuid
                  ? "Reset typography to defaults"
                  : "Reset typography settings"
              }
              size="flex"
              variant="link"
              className={action}
              disabled={!canResetTypography}
              onPress={() => {
                if (bookUuid) {
                  updateBookPreference({
                    bookUuid,
                    name: "typography",
                    value: {},
                  })
                } else {
                  save("typography", defaultPreferences.typography)
                }
              }}
            >
              <Text>Reset typography</Text>
            </Button>
          </View>
        </>
      )}
      {section === "Layout" && (
        <>
          <View className={field}>
            <Text className="text-base">Reader layout</Text>
            <ButtonGroup
              value={!!layout.scroll}
              onChange={(scroll: boolean) =>
                save("layout", { ...layout, scroll })
              }
            >
              <ButtonGroupButton
                accessibilityLabel="Use page layout"
                size="flex"
                className={segment}
                value={false}
              >
                <Text>Page</Text>
              </ButtonGroupButton>
              <ButtonGroupButton
                accessibilityLabel="Use scroll layout"
                size="flex"
                className={segment}
                value={true}
              >
                <Text>Scroll</Text>
              </ButtonGroupButton>
            </ButtonGroup>
          </View>
          <View className={field}>
            <Text className="text-base">Text alignment</Text>
            <ButtonGroup
              value={typography.alignment}
              onChange={(alignment: "justify" | "left") =>
                save("typography", { ...typography, alignment })
              }
            >
              <ButtonGroupButton
                accessibilityLabel="Justify text alignment"
                size="flex"
                className={segment}
                value="justify"
              >
                <Text>Justify</Text>
              </ButtonGroupButton>
              <ButtonGroupButton
                accessibilityLabel="Use left text alignment"
                size="flex"
                className={segment}
                value="left"
              >
                <Text>Left</Text>
              </ButtonGroupButton>
            </ButtonGroup>
          </View>
          <ReadingSlider
            label="Left margin"
            pixels
            start={0}
            value={layout.marginLeft ?? 0}
            onChange={(marginLeft) => save("layout", { ...layout, marginLeft })}
          />
          <ReadingSlider
            label="Right margin"
            pixels
            start={0}
            value={layout.marginRight ?? 0}
            onChange={(marginRight) =>
              save("layout", { ...layout, marginRight })
            }
          />
          <View className={cn(field, "min-h-12")}>
            <Text className="text-base">
              Floating toolbars{bookUuid && " · All books"}
            </Text>
            <Switch
              accessibilityLabel="Floating toolbars, all books"
              checked={defaults.floatingToolbar}
              onCheckedChange={(value) =>
                updateGlobalPreference({ name: "floatingToolbar", value })
              }
            />
          </View>
        </>
      )}
      {section === "Narration" && (
        <>
          <View className={field}>
            <Text className="text-base">Narrated text</Text>
            <ButtonGroup
              value={decorator}
              onChange={(value: ReadaloudDecoratorStyle) =>
                save("readaloudDecoratorStyle", value)
              }
            >
              <ButtonGroupButton
                accessibilityLabel="Use highlight readaloud decoration"
                size="flex"
                className={segment}
                value="highlight"
              >
                <Text maxFontSizeMultiplier={1.5}>Highlight</Text>
              </ButtonGroupButton>
              <ButtonGroupButton
                accessibilityLabel="Use underline readaloud decoration"
                size="flex"
                className={segment}
                value="underline"
              >
                <Text maxFontSizeMultiplier={1.5}>Underline</Text>
              </ButtonGroupButton>
            </ButtonGroup>
          </View>
          {decorator === "highlight" && (
            <View className={field}>
              <Text className="text-base">Highlight color</Text>
              <ColorPickerDialog
                key={highlightColor}
                initialValue={highlightColor}
                onSave={(value) => save("readaloudColor", value)}
              />
            </View>
          )}
        </>
      )}

      {bookUuid && section !== "Theme" && (
        <View className="items-start gap-2 pt-4">
          <Text className="text-foreground/75 text-sm">
            Use this book’s typography, page layout and narration as defaults
            for other books. Their own settings will stay in place.
          </Text>
          <Button
            size="flex"
            variant="outline"
            className="min-h-12 sm:min-h-12"
            disabled={!canSetDefaults || setDefaults.isLoading}
            onPress={() => setBookPreferencesAsDefaults({ bookUuid })}
          >
            <Text>{setDefaults.isLoading ? "Saving…" : "Set as defaults"}</Text>
          </Button>
        </View>
      )}
      {(bookUpdate.isError || globalUpdate.isError || setDefaults.isError) && (
        <Text role="alert" className="text-destructive mt-2">
          Could not save reading settings. Please try again.
        </Text>
      )}
    </View>
  )

  return (
    <View className={cn("w-full gap-3", bookUuid && "flex-1")}>
      <View
        className="border-border flex-row border-b"
        accessibilityRole="tablist"
      >
        {sections.map((name) => (
          <Pressable
            key={name}
            accessibilityRole="tab"
            accessibilityState={{ selected: section === name }}
            onPress={() => setSection(name)}
            className={cn(
              "min-h-12 flex-1 items-center justify-center border-b-2 py-1",
              section === name ? "border-primary" : "border-transparent",
            )}
          >
            <Text
              className={cn(
                "text-center text-sm",
                section === name ? "font-semibold" : "text-muted-foreground",
              )}
            >
              {name}
            </Text>
          </Pressable>
        ))}
      </View>
      {bookUuid ? (
        <ScrollView
          key={section}
          className="flex-1"
          contentContainerClassName="pb-6"
        >
          {controls}
        </ScrollView>
      ) : (
        controls
      )}
    </View>
  )
}
