import { router, useGlobalSearchParams } from "expo-router"
import { View } from "react-native"

import { RecentPositions } from "@/components/toolbarItems/navigation/RecentPositions"
import { TableOfContents } from "@/components/toolbarItems/navigation/TableOfContents"
import { TrackLisk } from "@/components/toolbarItems/navigation/TrackList"
import { Text } from "@/components/ui/text"
import { useIsFocused } from "@/hooks/useIsFocused"
import { useAppSelector } from "@/store/appState"
import {
  getCurrentlyPlayingBookUuid,
  getCurrentlyPlayingFormat,
} from "@/store/selectors/bookshelfSelectors"
import { type UUID } from "@/uuid"

type NavigationMenuParams = {
  uuid?: UUID
  format?: "readaloud" | "ebook" | "audiobook"
  mode?: "text" | "audio"
}

export default function ContentsScreen() {
  const params = useGlobalSearchParams<NavigationMenuParams>()
  const selectedUuid = useAppSelector(getCurrentlyPlayingBookUuid)
  const selectedFormat = useAppSelector(getCurrentlyPlayingFormat)
  const uuid = params.uuid ?? selectedUuid
  const format = params.format ?? selectedFormat
  const mode = format === "audiobook" ? "audio" : (params.mode ?? "text")
  const focused = useIsFocused()
  if (!focused) return null
  if (!uuid || !format) {
    return (
      <Text className="text-muted-foreground p-5">
        Open a book to view its contents.
      </Text>
    )
  }

  return (
    <View className="bg-background flex-1">
      <RecentPositions
        bookUuid={uuid}
        format={format}
        surface={mode}
        onClose={() => router.dismiss()}
      />
      {mode === "audio" || format === "audiobook" ? (
        <TrackLisk
          bookUuid={uuid}
          format={format}
          onClose={() => router.dismiss()}
        />
      ) : (
        <TableOfContents
          key={`${uuid}:${format}`}
          bookUuid={uuid}
          format={format}
          onClose={() => router.dismiss()}
        />
      )}
    </View>
  )
}
