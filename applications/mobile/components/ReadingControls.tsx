import {
  ChevronDown,
  ChevronUp,
  Minus,
  Plus,
  RotateCcw,
} from "lucide-react-native"
import { type ReactNode, useLayoutEffect, useRef, useState } from "react"
import { Pressable, View, useWindowDimensions } from "react-native"

import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"

import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
import { Slider } from "./ui/slider"
import { Text } from "./ui/text"

export function Reset({
  label,
  onPress,
}: {
  label: string
  onPress: () => void
}) {
  return (
    <Button
      size="icon"
      variant="ghost"
      className="min-h-12 min-w-12"
      accessibilityLabel={`Reset ${label}`}
      onPress={onPress}
    >
      <Icon as={RotateCcw} size={16} className="text-foreground/65" />
    </Button>
  )
}

export function ReadingSlider({
  label,
  value,
  min = 0,
  max,
  step = 1,
  unit = " px",
  displayValue,
  onChange,
  reset,
}: {
  label: string
  value: number
  min?: number
  max: number
  step?: number
  unit?: string
  displayValue?: string | undefined
  onChange: (value: number) => void
  reset?: number | (() => void)
}) {
  const { fontScale, width } = useWindowDimensions()
  const stacked =
    fontScale > 1.25 || width < 330 || (width >= 600 && width < 740)
  const latest = useRef(value)
  useLayoutEffect(() => {
    latest.current = value
  }, [value])
  function update(next: number) {
    const rounded = Math.round(Math.max(min, Math.min(max, next)) * 1000) / 1000
    if (rounded === latest.current) return
    latest.current = rounded
    onChange(rounded)
  }
  return (
    <View className={cn("min-h-12", !stacked && "flex-row items-center")}>
      <View
        className={
          stacked
            ? "flex-row flex-wrap items-center gap-x-3"
            : "w-[30%] max-w-36"
        }
      >
        <Text className={stacked ? "shrink" : "shrink text-sm font-medium"}>
          {label}
        </Text>
        <Text className="text-foreground/75 text-sm tabular-nums">
          {displayValue ?? `${Math.round(value * 1000) / 1000}${unit}`}
        </Text>
      </View>
      <View className={cn("flex-row items-center", !stacked && "flex-1")}>
        <Button
          size="icon"
          variant="ghost"
          className="min-h-12 min-w-12"
          accessibilityLabel={`Decrease ${label}`}
          disabled={value <= min}
          onPress={() => update(latest.current - step)}
        >
          <Icon as={Minus} size={18} />
        </Button>
        <Slider
          accessibilityLabel={label}
          className="min-h-12 flex-1"
          start={min}
          stop={max}
          step={step}
          value={value}
          onValueChange={update}
        />
        <Button
          size="icon"
          variant="ghost"
          className="min-h-12 min-w-12"
          accessibilityLabel={`Increase ${label}`}
          disabled={value >= max}
          onPress={() => update(latest.current + step)}
        >
          <Icon as={Plus} size={18} />
        </Button>
        {reset !== undefined && (
          <Reset
            label={label}
            onPress={
              typeof reset === "function" ? reset : () => onChange(reset)
            }
          />
        )}
      </View>
    </View>
  )
}

export function Choices<T extends string>({
  label,
  choices,
  value,
  onChange,
  onReset,
}: {
  label: string
  choices: readonly T[]
  value: T | null
  onChange: (value: T) => void
  onReset?: () => void
}) {
  const { width, fontScale } = useWindowDimensions()
  const inline = width / fontScale >= 600
  return (
    <View className={cn("gap-1", inline && "flex-row items-center")}>
      <View
        className={cn(
          "flex-row items-center justify-between",
          inline && "w-36",
        )}
      >
        <Text className="flex-1">{label}</Text>
        {!inline && onReset && <Reset label={label} onPress={onReset} />}
      </View>
      <View className={cn("flex-row flex-wrap gap-2", inline && "flex-1")}>
        {choices.map((option) => (
          <Pressable
            key={option}
            accessibilityRole="radio"
            accessibilityLabel={`${label}, ${option}`}
            accessibilityState={{ checked: option === value }}
            onPress={() => onChange(option)}
            className={cn(
              "border-border min-h-12 grow justify-center rounded-lg border px-2 py-1 active:opacity-70",
              option === value && "border-primary bg-primary/10",
            )}
          >
            <Text
              className={cn(
                "self-stretch text-center text-sm font-medium",
                option === value && "text-primary",
              )}
            >
              {option}
            </Text>
          </Pressable>
        ))}
      </View>
      {inline && onReset && <Reset label={label} onPress={onReset} />}
    </View>
  )
}

export function More({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <View
      className={cn(
        "border-border w-full border-t",
        !open && "sm:w-auto sm:grow",
      )}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="min-h-12 flex-row items-center gap-3"
      >
        <Text className="flex-1 font-medium">{label}</Text>
        <Icon as={open ? ChevronUp : ChevronDown} size={18} />
      </Pressable>
      {open && <View className="gap-2">{children}</View>}
    </View>
  )
}

export function Toggle({
  label,
  value,
  onChange,
}: {
  label: string
  value: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <View className="min-h-12 flex-row items-center gap-3">
      <Text className="flex-1">{label}</Text>
      <Switch
        accessibilityLabel={label}
        checked={value}
        onCheckedChange={onChange}
      />
    </View>
  )
}
