import { ChevronDown, ChevronRight } from "lucide-react-native"
import { useEffect, useState } from "react"
import { View } from "react-native"
import { ScrollView } from "react-native-gesture-handler"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { usePassageNavigation } from "@/hooks/usePassageSurface"
import { logger } from "@/logger"
import { getHrefChapterTitle } from "@/links"
import { getAudiobookLocatorDetails } from "@/modules/readium"
import { useAppDispatch } from "@/store/appState"
import { useGetBookQuery } from "@/store/localApi"
import {
  loadRecentPositions,
  recentPositionKey,
  type RecentPosition,
} from "@/store/recentPositions"
import { formatTime } from "@/store/selectors/bookshelfSelectors"
import {
  isMoving,
  passageSlice,
  type PassageContext,
} from "@/store/slices/passageSlice"

export function RecentPositions({
  bookUuid,
  format,
  surface,
  onClose,
}: PassageContext & { onClose: () => void }) {
  const dispatch = useAppDispatch()
  const context = { bookUuid, format, surface }
  const navigation = usePassageNavigation(context)
  const { currentData: book } = useGetBookQuery({ uuid: bookUuid })
  const key = book && recentPositionKey(context, book)
  const [state, setState] = useState<{
    key: string
    entries: RecentPosition[]
  } | null>(null)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const expanded = key != null && expandedKey === key

  useEffect(() => {
    if (!key) return
    let active = true
    void loadRecentPositions(key).then(
      (entries) => {
        if (active) setState({ key, entries })
      },
      (error: unknown) =>
        logger.warn("Could not load recent reading positions", error),
    )
    return () => {
      active = false
    }
  }, [key])

  const origin = book?.position?.locator
  if (!book || !origin || !key || state?.key !== key || !state.entries.length)
    return null
  const toc =
    format === "readaloud"
      ? book.readaloud?.epubManifest?.toc
      : book.ebook?.manifest?.toc
  const busy = isMoving(navigation?.move)
  return (
    <View className="border-border border-b px-2">
      <Button
        variant="ghost"
        accessibilityState={{ expanded }}
        className="min-h-12 justify-start gap-2"
        onPress={() => setExpandedKey(expanded ? null : key)}
      >
        <Icon
          as={expanded ? ChevronDown : ChevronRight}
          className="text-muted-foreground"
          size={16}
        />
        <Text className="text-sm font-semibold">Recent positions</Text>
      </Button>
      {expanded && (
        <ScrollView style={{ maxHeight: 196 }}>
          {state.entries.map(({ locator, reason, timestamp }) => {
            const audio =
              format === "audiobook"
                ? getAudiobookLocatorDetails(locator, book.audiobook?.manifest)
                : null
            const chapter =
              audio?.title ??
              (toc && getHrefChapterTitle(locator.href, toc)) ??
              locator.title ??
              "Saved position"
            const kind =
              reason === "remote"
                ? "Other device"
                : reason === "seek"
                  ? "Seek"
                  : reason === "opened"
                    ? "Opened"
                    : "Jump"
            return (
              <Button
                key={`${timestamp}:${locator.href}:${locator.locations?.fragments?.[0] ?? locator.locations?.textStart ?? locator.locations?.progression ?? ""}`}
                variant="ghost"
                disabled={busy}
                className="h-auto min-h-12 flex-col items-start justify-center"
                onPress={() => {
                  dispatch(
                    passageSlice.actions.jump({
                      ...context,
                      purpose: "reference",
                      origin,
                      target: { locator },
                    }),
                  )
                  onClose()
                }}
              >
                <Text className="text-sm font-medium">
                  {chapter}
                  {audio ? ` · ${formatTime(audio.timestamp)}` : ""}
                </Text>
                <Text className="text-muted-foreground text-xs">
                  {kind} · {new Date(timestamp).toLocaleString()}
                </Text>
              </Button>
            )
          })}
        </ScrollView>
      )}
    </View>
  )
}
