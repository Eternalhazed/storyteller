import { router, useLocalSearchParams } from "expo-router"
import { useMemo, useState } from "react"
import {
  PanResponder,
  Pressable,
  useWindowDimensions,
  View,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { ReadingSettings } from "@/components/ReadingSettings"
import { type UUID } from "@/uuid"

export default function ReadingSettingsScreen() {
  const { uuid } = useLocalSearchParams<{ uuid: UUID }>()
  const { height } = useWindowDimensions()
  const { top, bottom } = useSafeAreaInsets()
  const [expanded, setExpanded] = useState(false)
  const available = height - top - bottom
  const compact = Math.min(available, Math.max(230, Math.round(available / 3)))
  const full = Math.min(
    available,
    Math.max(compact + 80, Math.round(available * 0.8)),
  )
  const drag = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, { dy }) => Math.abs(dy) > 8,
        onPanResponderRelease: (_, { dy }) => {
          if (dy < -20) setExpanded(true)
          if (dy > 20) {
            if (expanded) setExpanded(false)
            else router.back()
          }
        },
      }),
    [expanded],
  )

  return (
    <View className="flex-1 justify-end" accessibilityViewIsModal>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close reading appearance"
        className="flex-1"
        onPress={() => router.back()}
      />
      <View
        className="bg-background border-border px-safe-or-4 sm:px-safe-or-6 rounded-t-xl border-t"
        style={{
          height: (expanded ? full : compact) + bottom,
          paddingBottom: bottom,
        }}
      >
        <View {...drag.panHandlers}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              expanded
                ? "Collapse reading appearance"
                : "Expand reading appearance"
            }
            accessibilityState={{ expanded }}
            onPress={() => setExpanded(!expanded)}
            className="h-10 items-center justify-center"
          >
            <View className="bg-muted-foreground/60 h-1 w-12 rounded-full" />
          </Pressable>
        </View>
        <ReadingSettings bookUuid={uuid} />
      </View>
    </View>
  )
}
