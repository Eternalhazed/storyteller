import {
  MAX_SUBJECT_LENGTH,
  MAX_SUBJECT_PICKS,
  cleanSubject,
  subjectKey,
} from "@storyteller/web/src/recommendations/subjects"
import {
  type FormatPreference,
  type SeriesLength,
  type SeriesShape,
} from "@storyteller/web/src/recommendations/types"
import { useState } from "react"
import { View } from "react-native"

import {
  subjectChoices,
  toggleSeriesLength,
  toggleSubject,
} from "@/store/recommendations"

import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { Switch } from "./ui/switch"
import { Text } from "./ui/text"

type Option<Value extends string> = readonly [Value, string]

export const SERIES_SHAPES: readonly Option<SeriesShape>[] = [
  ["series", "Series"],
  ["standalone", "Standalone"],
  ["either", "Either"],
]
const LENGTH_OPTIONS: readonly Option<SeriesLength | "any">[] = [
  ["any", "Any length"],
  ["short", "Short (2–4)"],
  ["medium", "Medium (5–9)"],
  ["long", "Long (10+)"],
]
export const FORMATS: readonly Option<FormatPreference>[] = [
  ["read", "Read"],
  ["listen", "Listen"],
  ["readalong", "Read-along"],
  ["any", "Any"],
]

export function ChoiceChips<Value extends string>({
  options,
  selected,
  choose,
  disabled,
}: {
  options: readonly Option<Value>[]
  selected: Value | readonly Value[] | null
  choose: (value: Value) => void
  disabled?: boolean | ((value: Value) => boolean) | undefined
}) {
  return (
    <View className="flex-row flex-wrap gap-2">
      {options.map(([value, label]) => {
        const active =
          typeof selected === "string"
            ? selected === value
            : !!selected?.includes(value)
        return (
          <Button
            key={value}
            variant={active ? "default" : "outline"}
            size="flex"
            className="max-w-full"
            disabled={
              typeof disabled === "function" ? disabled(value) : disabled
            }
            accessibilityLabel={label}
            accessibilityState={{ selected: active }}
            onPress={() => choose(value)}
          >
            <Text className="shrink" numberOfLines={1}>
              {label}
            </Text>
          </Button>
        )
      })}
    </View>
  )
}

export function SeriesLengthChips({
  selected,
  onChange,
  disabled,
}: {
  selected: SeriesLength[]
  onChange: (lengths: SeriesLength[]) => void
  disabled: boolean
}) {
  return (
    <View className="gap-2">
      <Text>Series length (choose any that fit)</Text>
      <ChoiceChips
        options={LENGTH_OPTIONS}
        selected={selected.length ? selected : "any"}
        choose={(value) => onChange(toggleSeriesLength(selected, value))}
        disabled={disabled}
      />
    </View>
  )
}

export function SubjectPicker({
  profile,
  selected,
  other = [],
  onChange,
  inputLabel,
  disabled,
}: {
  profile: readonly string[]
  selected: string[]
  other?: readonly string[]
  onChange: (subjects: string[]) => void
  inputLabel: string
  disabled: boolean
}) {
  const [draft, setDraft] = useState("")
  const [custom, setCustom] = useState<string[]>([])
  const [expanded, setExpanded] = useState(false)
  const subjects = subjectChoices(profile, [...selected, ...other, ...custom])
  const options = subjects.map((name) => [subjectKey(name), name] as const)
  const selectedKeys = selected.map(subjectKey)
  // The reader's own subjects and a few general ones first; the rest of the
  // general list behind "More subjects", so the screen stays short.
  const collapsedCount = Math.max(10, profile.length + 6)
  const shown = expanded
    ? options
    : options.filter(
        ([optionKey], index) =>
          index < collapsedCount || selectedKeys.includes(optionKey),
      )
  const hiddenCount = options.length - shown.length
  const atLimit = selected.length >= MAX_SUBJECT_PICKS
  const name = cleanSubject(draft)
  const key = subjectKey(name)
  const canAdd = !disabled && !atLimit && !!key && !selectedKeys.includes(key)

  function add() {
    if (!canAdd) return
    const existing = subjects.find((subject) => subjectKey(subject) === key)
    if (!existing) setCustom([...custom, name])
    onChange(toggleSubject(selected, existing ?? name))
    setDraft("")
  }

  return (
    <View className="gap-2">
      <ChoiceChips
        options={shown}
        selected={selectedKeys}
        choose={(value) => {
          const option = options.find(([optionKey]) => optionKey === value)
          if (option) onChange(toggleSubject(selected, option[1]))
        }}
        disabled={(value) =>
          disabled || (atLimit && !selectedKeys.includes(value))
        }
      />
      {(hiddenCount > 0 || expanded) && (
        <Button
          variant="ghost"
          className="self-start"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
        >
          <Text numberOfLines={1} className="text-primary">
            {expanded ? "Fewer subjects" : `More subjects (${hiddenCount})`}
          </Text>
        </Button>
      )}
      {atLimit && (
        <Text
          className="text-muted-foreground text-sm"
          accessibilityLiveRegion="polite"
        >
          Up to {MAX_SUBJECT_PICKS} subjects. Tap a selected subject to remove
          it.
        </Text>
      )}
      <View className="flex-row items-center gap-2">
        <Input
          className="min-w-0 flex-1"
          accessibilityLabel={inputLabel}
          placeholder="Add your own"
          value={draft}
          maxLength={MAX_SUBJECT_LENGTH}
          onChangeText={setDraft}
          onSubmitEditing={add}
          returnKeyType="done"
          editable={!disabled && !atLimit}
        />
        <Button variant="outline" disabled={!canAdd} onPress={add}>
          <Text numberOfLines={1}>Add</Text>
        </Button>
      </View>
    </View>
  )
}

export function RecommendationToggle({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean | undefined
}) {
  return (
    <View className="flex-row items-center justify-between gap-3 py-1">
      <Text className="flex-1">{label}</Text>
      <Switch
        accessibilityLabel={label}
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
      />
    </View>
  )
}
