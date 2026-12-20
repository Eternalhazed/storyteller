import { router, useLocalSearchParams } from "expo-router"
import { useEffect, useLayoutEffect, useState } from "react"
import {
  DeviceEventEmitter,
  Pressable,
  useWindowDimensions,
  View,
} from "react-native"
import { Gesture, GestureDetector } from "react-native-gesture-handler"
import Animated, {
  clamp,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { scheduleOnRN } from "react-native-worklets"

import { ReadingSettings } from "@/components/ReadingSettings"
import { appearanceSheetBounds } from "@/components/readingAppearance"
import { type UUID } from "@/uuid"

export default function ReadingSettingsScreen() {
  const { uuid } = useLocalSearchParams<{ uuid: UUID }>()
  const { height } = useWindowDimensions()
  const { bottom } = useSafeAreaInsets()
  const { min, max, initial } = appearanceSheetBounds(height, bottom)
  const [fraction, setFraction] = useState<number>()
  const size =
    fraction === undefined
      ? initial
      : clamp(Math.round(fraction * height), min, max)
  const panel = useSharedValue(size)
  const start = useSharedValue(size)
  const style = useAnimatedStyle(() => ({ height: panel.value }))
  useLayoutEffect(() => {
    panel.set(size)
  }, [panel, size])

  // Only notify the reader when the grip settles, never on each drag frame.
  const event = `storyteller:appearance:${uuid}`
  useEffect(() => {
    DeviceEventEmitter.emit(event, height - size)
  }, [event, height, size])
  useEffect(() => () => DeviceEventEmitter.emit(event, undefined), [event])

  function resize(next: number) {
    setFraction(clamp(next, min, max) / height)
  }
  const drag = Gesture.Pan()
    .activeOffsetY([-5, 5])
    .onBegin(({ absoluteY }) => {
      start.set(panel.get() + absoluteY)
    })
    .onUpdate(({ absoluteY }) => {
      panel.set(clamp(start.get() - absoluteY, min, max))
    })
    .onEnd(({ absoluteY }, success) => {
      const next = success
        ? clamp(Math.round(start.get() - absoluteY), min, max)
        : size
      panel.set(next)
      if (success) scheduleOnRN(resize, next)
    })
  const close = () => router.back()
  const tap = Gesture.Tap().onEnd((_, success) => {
    if (success) scheduleOnRN(close)
  })

  return (
    <View className="flex-1 justify-end" accessibilityViewIsModal>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close reading appearance"
        className="flex-1"
        onPress={close}
      />
      <Animated.View
        className="bg-background border-border px-safe-or-3 sm:px-safe-or-6 rounded-t-2xl border-t"
        style={[style, { paddingBottom: bottom }]}
      >
        <GestureDetector gesture={Gesture.Exclusive(drag, tap)}>
          <View
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel="Reading panel height"
            accessibilityHint="Drag up or down to resize. Tap to close."
            accessibilityValue={{
              min,
              now: size,
              max,
              text: `${Math.round((size / height) * 100)}%`,
            }}
            accessibilityActions={[
              { name: "increment" },
              { name: "decrement" },
              { name: "activate", label: "Close" },
            ]}
            onAccessibilityAction={({ nativeEvent: { actionName } }) => {
              if (actionName === "activate") close()
              if (actionName === "increment") resize(size + 48)
              if (actionName === "decrement") resize(size - 48)
            }}
            className="h-7 items-center justify-center"
          >
            <View className="bg-foreground/40 h-1 w-14 rounded-full" />
          </View>
        </GestureDetector>
        <ReadingSettings bookUuid={uuid} />
      </Animated.View>
    </View>
  )
}
