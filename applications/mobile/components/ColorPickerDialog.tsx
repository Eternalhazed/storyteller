import { useRef, useState } from "react"
import { View } from "react-native"
import {
  ReanimatedLogLevel,
  configureReanimatedLogger,
} from "react-native-reanimated"
import BaseColorPicker, {
  HueSlider,
  InputWidget as BaseInputWidget,
  Panel1,
  Preview,
  Swatches,
} from "reanimated-color-picker"
import { withUniwind } from "uniwind"

import { Button } from "@/components/ui/button"
import { Text } from "@/components/ui/text"

const ColorPicker = withUniwind(BaseColorPicker)

const InputWidget = withUniwind(BaseInputWidget)

configureReanimatedLogger({
  level: ReanimatedLogLevel.warn,
  strict: false, // Reanimated runs in strict mode by default
})

interface Props {
  initialValue: string
  onSave: (value: string) => void
}
export function ColorPickerDialog({ initialValue, onSave }: Props) {
  const draft = useRef(initialValue)
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <>
      <Button
        accessibilityLabel="Choose highlight color"
        accessibilityState={{ expanded: open }}
        className="min-h-12 self-start px-1"
        variant="ghost"
        size="flex"
        onPress={() => {
          draft.current = initialValue
          setOpen(!open)
        }}
      >
        <View
          className="border-border h-5 w-5 rounded-full border"
          style={{ backgroundColor: initialValue }}
        />
        <Text>Custom color</Text>
      </Button>
      {open && (
        <View className="w-full gap-3 py-2">
          <ColorPicker
            className="mx-auto w-full max-w-62.5 gap-4"
            value={initialValue}
            onChange={(result) => {
              draft.current = result.hex
            }}
          >
            <Preview />
            <Panel1 style={{ height: 110 }} />
            <HueSlider />
            <Swatches />
            <InputWidget
              iconColorClassName="text-foreground"
              inputClassName="border-secondary text-foreground"
              inputTitleClassName="text-foreground"
            />
          </ColorPicker>
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button size="flex" variant="ghost" onPress={close}>
              <Text>Cancel</Text>
            </Button>
            <Button
              size="flex"
              onPress={() => {
                onSave(draft.current.slice(0, 7))
                close()
              }}
            >
              <Text>Save</Text>
            </Button>
          </View>
        </View>
      )}
    </>
  )
}
