import { skipToken } from "@reduxjs/toolkit/query"
import { dequal } from "dequal"
import { Link } from "expo-router"
import { Check } from "lucide-react-native"
import { Pressable, View } from "react-native"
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
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "./ui/accordion"
import { Button } from "./ui/button"
import { Select, SelectItem, SelectTrigger, SelectValue } from "./ui/select"
import { Slider } from "./ui/slider"
import { Text } from "./ui/text"

type Props = {
  bookUuid?: UUID
}

const readerFonts: Record<string, string> = {
  Literata: "Literata_500Medium",
  "Source Serif 4": "SourceSerif4-Regular",
  Lora: "Lora-Regular",
  "Atkinson Hyperlegible": "AtkinsonHyperlegible-Regular",
  OpenDyslexic: "OpenDyslexic-Regular",
}
const fontNames = Object.keys(readerFonts)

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
  const previewFont = Object.hasOwn(readerFonts, fontFamily)
    ? readerFonts[fontFamily]
    : fontFamily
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

  return (
    <View
      className={cn("w-full max-w-140 self-center", bookUuid ? "pt-1" : "mt-8")}
    >
      <Text variant="h3">
        {bookUuid ? "Reading appearance" : "Reading defaults"}
      </Text>

      <View className="mt-1 flex-row flex-wrap items-center gap-x-3">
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
                  followsDevice ? "Stops following the device theme" : undefined
                }
                accessibilityState={{ selected }}
                className={cn(
                  "xs:basis-[21%] min-h-16 basis-[45%] grow justify-center gap-1 rounded-lg border-2 px-2 py-2 active:opacity-75",
                  selected ? "border-primary" : "border-border",
                )}
                style={{ backgroundColor: background }}
                onPress={() => {
                  if (defaults[preference] !== name) {
                    updateGlobalPreference({ name: preference, value: name })
                  }
                  if (defaults.darkMode !== isDark) {
                    updateGlobalPreference({ name: "darkMode", value: isDark })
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

      <View className="border-border gap-2 border-t pt-3">
        <View className={field}>
          <Text variant="h4">Typography</Text>
          {bookUuid && (
            <Text className="text-foreground/75 text-sm">
              This{"\u00a0"}book
            </Text>
          )}
        </View>
        <View className={field}>
          <Text>Font family</Text>
          <Select
            value={{ value: fontFamily, label: fontFamily }}
            onValueChange={(option) => {
              if (option)
                save("typography", { ...typography, fontFamily: option.value })
            }}
          >
            <SelectTrigger
              accessibilityLabel={`Font family, ${fontFamily}`}
              className="min-h-12 max-w-full"
            >
              <SelectValue
                className="shrink text-base"
                style={{ fontFamily: previewFont }}
              />
            </SelectTrigger>
            {fontNames.map((name) => (
              <SelectItem key={name} label={name} value={name} />
            ))}
            {defaults.customFonts.map(({ name }) =>
              Object.hasOwn(readerFonts, name) ? null : (
                <SelectItem key={name} label={name} value={name} />
              ),
            )}
          </Select>
        </View>
        <ReadingSlider
          label="Font size"
          start={0.7}
          value={typography.scale}
          onChange={(scale) => save("typography", { ...typography, scale })}
        />
        <ReadingSlider
          label="Line height"
          start={1}
          value={typography.lineHeight}
          onChange={(lineHeight) =>
            save("typography", { ...typography, lineHeight })
          }
        />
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
              updateBookPreference({ bookUuid, name: "typography", value: {} })
            } else {
              save("typography", defaultPreferences.typography)
            }
          }}
        >
          <Text>Reset typography</Text>
        </Button>
      </View>

      <View className="border-border border-t">
        <Accordion type="multiple" collapsible>
          <AccordionItem value="layout">
            <AccordionTrigger
              accessibilityLabel="Page layout"
              className="items-center"
            >
              <View className={cn(field, "flex-1")}>
                <Text className="text-lg font-semibold">Page layout</Text>
                <Text className="text-foreground/75 shrink text-sm">
                  {layout.scroll ? "Scroll" : "Page"} · Margins and alignment
                </Text>
              </View>
            </AccordionTrigger>
            <AccordionContent className="gap-2">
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
                onChange={(marginLeft) =>
                  save("layout", { ...layout, marginLeft })
                }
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
            </AccordionContent>
          </AccordionItem>
          <AccordionItem value="narration">
            <AccordionTrigger
              accessibilityLabel="Narration"
              className="items-center"
            >
              <View className={cn(field, "flex-1")}>
                <Text className="text-lg font-semibold">Narration</Text>
                <Text className="text-foreground/75 shrink text-sm">
                  {decorator === "highlight"
                    ? "Highlight and color"
                    : "Underline"}
                </Text>
              </View>
            </AccordionTrigger>
            <AccordionContent className="gap-2">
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
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </View>

      {bookUuid && (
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
}
