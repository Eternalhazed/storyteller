import { LegendList } from "@legendapp/list/react-native"
import { skipToken } from "@reduxjs/toolkit/query"
import { BookOpen, Map as MapIcon } from "lucide-react-native"
import { useEffect, useMemo, useState } from "react"
import { Platform, type ScrollViewProps, View } from "react-native"
import { ScrollView } from "react-native-gesture-handler"

import { BookMapViewer } from "@/components/BookMapViewer"
import { useReaderFormSheetScrollPaddingBottom } from "@/components/toolbarItems/readerFormSheetLayout"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { usePassageNavigation } from "@/hooks/usePassageSurface"
import { cn } from "@/lib/utils"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import ReadiumModule from "@/modules/readium/src/ReadiumModule"
import {
  type ContentsSection,
  buildContents,
  currentContentsIndex,
} from "@/modules/readium/src/contents"
import { useAppDispatch } from "@/store/appState"
import { useGetBookMapsQuery, useGetBookQuery } from "@/store/localApi"
import { isMoving, passageSlice } from "@/store/slices/passageSlice"
import { type UUID } from "@/uuid"

function renderSheetScrollView(props: ScrollViewProps) {
  return <ScrollView {...props} />
}

interface Props {
  bookUuid: UUID
  format: "readaloud" | "ebook"
  onClose: () => void
}

export function TableOfContents({ bookUuid, format, onClose }: Props) {
  const dispatch = useAppDispatch()
  const paddingBottom = useReaderFormSheetScrollPaddingBottom()
  const context = { bookUuid, format, surface: "text" } as const
  const navigation = usePassageNavigation(context)
  const {
    currentData: book,
    isLoading,
    isError,
  } = useGetBookQuery({ uuid: bookUuid })
  const { currentData: maps } = useGetBookMapsQuery(
    Platform.OS === "android" ? { bookUuid } : skipToken,
  )
  const [showMaps, setShowMaps] = useState(false)
  const [sections, setSections] = useState<ContentsSection[] | null>()
  const manifest =
    format === "readaloud"
      ? book?.readaloud?.epubManifest
      : book?.ebook?.manifest
  const audio = format === "readaloud" ? book?.readaloud?.audioManifest : null
  const publisher = useMemo(() => buildContents(manifest), [manifest])
  const recover = Platform.OS === "android" && !!book && publisher.sparse
  useEffect(() => {
    if (!recover) return
    let active = true
    void ReadiumModule.getContentsSections(bookUuid).then(
      (result) => {
        if (active) setSections(result)
      },
      () => {
        if (active) setSections(null)
      },
    )
    return () => {
      active = false
    }
  }, [bookUuid, recover])

  const { beginning, entries } = useMemo(
    () =>
      recover && sections
        ? buildContents(manifest, sections, audio)
        : publisher,
    [recover, sections, manifest, audio, publisher],
  )
  const origin = book?.position?.locator
  const current =
    navigation?.preview || navigation?.detached
      ? navigation.viewport.locator
      : origin
  const index = useMemo(
    () => currentContentsIndex(entries, current),
    [entries, current],
  )
  const busy = isMoving(navigation?.move)
  const recovering = recover && sections === undefined

  function jump(locator: ReadiumLocator, purpose: "chapter" | "reference") {
    if (!origin || busy) return
    dispatch(
      passageSlice.actions.jump({
        ...context,
        purpose,
        origin,
        target: { locator },
      }),
    )
    onClose()
  }

  if (isLoading)
    return <Text className="text-muted-foreground p-5">Loading contents…</Text>
  if (!book || !origin)
    return (
      <Text className="text-muted-foreground p-5" accessibilityRole="alert">
        {isError
          ? "Couldn’t load contents. Reopen the book and try again."
          : "Reading position unavailable. Reopen the book to navigate."}
      </Text>
    )

  return (
    <>
      <View className="border-border flex-row flex-wrap items-center gap-1 border-b px-2 py-1">
        {beginning && (
          <Button
            variant="ghost"
            size="flex"
            className="min-h-12 justify-start px-3 sm:min-h-12"
            disabled={busy}
            accessibilityHint="Preview the first page without changing your place"
            onPress={() => jump(beginning, "reference")}
          >
            <Icon as={BookOpen} size={18} />
            <View className="shrink">
              <Text>Beginning of book</Text>
              <Text className="text-muted-foreground text-xs">
                Preview the opening pages
              </Text>
            </View>
          </Button>
        )}
        {!!maps?.length && (
          <Button
            variant="ghost"
            size="flex"
            className="min-h-12 px-3 sm:min-h-12"
            onPress={() => setShowMaps(true)}
          >
            <Icon as={MapIcon} size={18} />
            <View className="shrink">
              <Text>Maps</Text>
              <Text className="text-muted-foreground text-xs">
                {maps.length} {maps.length === 1 ? "map" : "maps"} available
              </Text>
            </View>
          </Button>
        )}
      </View>
      {showMaps && !!maps?.length && (
        <BookMapViewer
          bookUuid={bookUuid}
          maps={maps}
          onClose={() => setShowMaps(false)}
        />
      )}
      {recovering && (
        <Text
          className="text-muted-foreground px-5 py-2 text-sm"
          accessibilityLiveRegion="polite"
        >
          Finding chapters…
        </Text>
      )}
      {entries.length ? (
        <>
          {sections === null && (
            <Text className="text-muted-foreground px-5 py-2 text-sm">
              Couldn’t read chapter headings. Showing available sections.
            </Text>
          )}
          <LegendList
            key={recovering ? "sections" : "chapters"}
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingBottom, paddingHorizontal: 8 }}
            data={entries}
            estimatedItemSize={48}
            initialScrollIndex={Math.max(0, index - 1)}
            extraData={index}
            recycleItems
            renderScrollComponent={renderSheetScrollView}
            keyExtractor={(_, i) => String(i)}
            renderItem={({ item, index: i }) => (
              <Button
                variant="ghost"
                size="flex"
                disabled={busy}
                accessibilityState={{ selected: index === i }}
                className={cn(
                  "min-h-12 justify-start border border-transparent px-3 py-3 sm:min-h-12",
                  index === i && "border-border bg-secondary",
                )}
                style={{ marginLeft: Math.min(3, item.depth) * 16 }}
                onPress={() => jump(item.locator, "chapter")}
              >
                <Text className="flex-1 text-sm font-semibold">
                  {item.title}
                </Text>
              </Button>
            )}
          />
        </>
      ) : (
        !recovering && (
          <Text className="text-muted-foreground p-5" accessibilityRole="alert">
            {sections === null || isError
              ? "Couldn’t load contents. Reopen the book and try again."
              : "This edition has no available text sections."}
          </Text>
        )
      )}
    </>
  )
}
