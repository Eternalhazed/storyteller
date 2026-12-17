import { useRef, useState } from "react"
import { Modal, Pressable, ScrollView, View } from "react-native"
import { GestureHandlerRootView } from "react-native-gesture-handler"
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
        className="border-border h-12 w-12 rounded-full border sm:h-12 sm:w-12"
        variant="ghost"
        style={{ backgroundColor: initialValue }}
        size="icon"
        onPress={() => {
          draft.current = initialValue
          setOpen(true)
        }}
      />
      {/* The app's portal is behind the native reader sheet on Android. */}
      {open && (
        <Modal transparent onRequestClose={close}>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <Pressable
              accessible={false}
              className="absolute inset-0 bg-black/50"
              onPress={close}
            />
            <View className="bg-background m-auto max-h-[90%] w-[92%] max-w-100 gap-3 rounded-lg p-4">
              <Text variant="h4">Highlight color</Text>
              <ScrollView keyboardShouldPersistTaps="handled">
                <ColorPicker
                  className="mx-auto w-full max-w-62.5 gap-4"
                  value={initialValue}
                  onChange={(result) => {
                    draft.current = result.hex
                  }}
                >
                  <Preview />
                  <Panel1 />
                  <HueSlider />
                  <Swatches />
                  <InputWidget
                    iconColorClassName="text-foreground"
                    inputClassName="border-secondary text-foreground"
                    inputTitleClassName="text-foreground"
                  />
                </ColorPicker>
              </ScrollView>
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
          </GestureHandlerRootView>
        </Modal>
      )}
    </>
  )
}
