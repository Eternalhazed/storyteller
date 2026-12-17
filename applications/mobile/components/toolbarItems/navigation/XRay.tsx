import { LegendList } from "@legendapp/list/react-native"
import { skipToken } from "@reduxjs/toolkit/query"
import { useFocusEffect } from "expo-router"
import {
  ArrowLeft,
  ArrowUpDown,
  ChevronRight,
  ListChecks,
  RefreshCw,
  TextQuote,
} from "lucide-react-native"
import { useCallback, useMemo, useState } from "react"
import { BackHandler, type ScrollViewProps, View } from "react-native"
import { ScrollView } from "react-native-gesture-handler"
import { withUniwind } from "uniwind"

import {
  type Xray,
  type XrayEntityView,
  chapterIndexOf,
  viewXray,
} from "@storyteller/xray/view"

import { LoadingView } from "@/components/LoadingView"
import { XrayTypeBadge, xrayEntityTypeIcons } from "@/components/XrayTypeBadge"
import { useReaderFormSheetScrollPaddingBottom } from "@/components/toolbarItems/readerFormSheetLayout"
import { ButtonGroup, ButtonGroupButton } from "@/components/ui/ButtonGroup"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { useIsFocused } from "@/hooks/useIsFocused"
import { useXrayLocation } from "@/hooks/useXrayReader"
import { cn } from "@/lib/utils"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import { passageSlice } from "@/store/slices/passageSlice"
import { useGetBookQuery, useGetBookXrayQuery } from "@/store/localApi"
import {
  getCurrentlyPlayingFormat,
  getReturnToPosition,
} from "@/store/selectors/bookshelfSelectors"
import { canUseXray, getXraySnapshot } from "@/store/xrayBoundary"
import {
  type XrayChapterLink,
  type XrayDetailRow,
  type XrayScope,
  buildXrayJump,
  getScopedXrayEntities,
  getXrayChapterLinks,
  getXrayDetailRows,
  getXrayEntitySummary,
  splitXrayNames,
  xrayEntityTypeLabels,
  xrayScopeLabels,
} from "@/store/xrayNavigation"
import { type UUID } from "@/uuid"

import {
  getLastXrayScope,
  setLastXrayScope,
} from "./navigationMenuSessionState"

const EntityList = withUniwind(LegendList<XrayEntityView>)
const DetailList = withUniwind(LegendList<XrayDetailRow>)

// The same scroll view the other reader menu tabs use. Without it, a swipe
// down inside a scrolled list closes the sheet instead of scrolling back up.
function renderSheetScrollView(props: ScrollViewProps) {
  return <ScrollView {...props} />
}

function EntitySeparator() {
  return <View className="bg-border ml-[60px] h-px" />
}

const scopes: XrayScope[] = ["now", "chapter", "book"]
const entityTypes: {
  type: XrayEntityView["type"]
  label: string
}[] = [
  { type: "character", label: "People" },
  { type: "place", label: "Places" },
  { type: "group", label: "Groups" },
  { type: "thing", label: "Things" },
]

interface Props {
  bookUuid?: UUID | undefined
  format?: "readaloud" | "ebook" | "audiobook" | undefined
  mode?: "text" | "audio" | undefined
  onClose?: (() => void) | undefined
  initialEntityId?: number | undefined
  selectionBoundary?: number | undefined
}

export function XRay(props: Props) {
  const isFocused = useIsFocused()
  // A blurred tab or closed sheet owns no position subscription or view work.
  return isFocused ? (
    <XrayContent
      key={`${props.bookUuid}:${props.format}:${props.mode}`}
      {...props}
    />
  ) : null
}

function XrayContent({
  bookUuid,
  format: formatProp,
  mode = "text",
  onClose,
  initialEntityId,
  selectionBoundary,
}: Props) {
  const dispatch = useAppDispatch()
  const selectedFormat = useAppSelector(getCurrentlyPlayingFormat)
  const format = formatProp ?? selectedFormat ?? "readaloud"
  const paddingBottom = useReaderFormSheetScrollPaddingBottom()
  const [scope, setScope] = useState(getLastXrayScope)
  const [type, setType] = useState<XrayEntityView["type"] | null>(null)
  const [entityId, setEntityId] = useState<number | null>(
    initialEntityId ?? null,
  )
  const { currentData: book } = useGetBookQuery(
    bookUuid ? { uuid: bookUuid } : skipToken,
  )
  const { currentData: xray, isLoading } = useGetBookXrayQuery(
    bookUuid ? { bookUuid } : skipToken,
  )
  const returnPosition = useAppSelector((state) =>
    bookUuid ? getReturnToPosition(state, bookUuid) : null,
  )
  const {
    locator: currentLocator,
    previewAnchor,
    refresh,
  } = useXrayLocation(
    bookUuid,
    format,
    mode,
    book?.position?.locator,
    !!xray?.entities.length,
  )
  const manifest =
    format === "readaloud"
      ? book?.readaloud?.epubManifest
      : format === "ebook"
        ? book?.ebook?.manifest
        : null
  const snapshot = useMemo(
    () =>
      xray
        ? getXraySnapshot({
            xray,
            locator: currentLocator,
            mode,
            previewAnchor,
            selectionBoundary,
          })
        : null,
    [xray, currentLocator, mode, previewAnchor, selectionBoundary],
  )
  const boundary = snapshot?.boundary ?? -1
  const views = useMemo(
    () => (xray ? viewXray(xray, boundary) : []),
    [xray, boundary],
  )
  const chapterLinks = useMemo(
    () => (xray ? getXrayChapterLinks(xray, manifest) : []),
    [xray, manifest],
  )
  const scoped = useMemo(
    () =>
      xray && snapshot
        ? getScopedXrayEntities({ xray, views, snapshot, scope, type })
        : [],
    [xray, views, snapshot, scope, type],
  )
  const entity = views.find((view) => view.id === entityId)
  const returnToList = useCallback(() => setEntityId(null), [])

  function jumpToSentence(ordinal: number) {
    if (!xray || !bookUuid || ordinal > boundary) return
    const jump = buildXrayJump({
      xray,
      ordinal,
      chapterLinks,
      format,
      currentLocator,
      returnPosition,
    })
    if (!jump || !currentLocator) return
    const excerpt = mode === "text" ? xray.sentences[ordinal] : undefined
    dispatch(
      passageSlice.actions.jump({
        bookUuid,
        format,
        surface: mode,
        purpose: "reference",
        origin: jump.currentLocator ?? currentLocator,
        target: { locator: jump.locator },
        ...(mode === "text" && { markMention: true }),
        ...(excerpt && { excerpt }),
      }),
    )
    onClose?.()
  }

  if (isLoading) return <LoadingView />
  if (!canUseXray({ xray, format, mode }) || !xray) {
    return (
      <View className="flex-1 items-center justify-center px-8 py-12">
        <Text className="text-muted-foreground text-center">
          X-Ray is not available for this book.
        </Text>
      </View>
    )
  }

  if (currentLocator === undefined) return <LoadingView />
  if (!snapshot) {
    return (
      <View className="flex-1 items-center justify-center px-8 py-12">
        <Text className="text-muted-foreground text-center">
          {mode === "audio"
            ? "X-Ray needs a synced narration position."
            : "X-Ray couldn’t match this page."}
        </Text>
        {mode === "text" && (
          <Button className="mt-3" variant="outline" onPress={refresh}>
            <Text>Check current page</Text>
          </Button>
        )}
      </View>
    )
  }

  const labels = {
    ...xrayScopeLabels,
    now:
      snapshot.source === "audio"
        ? "Just now"
        : snapshot.source === "sentence"
          ? "This sentence"
          : xrayScopeLabels.now,
  }
  const emptyScope = {
    book: "in the book so far",
    chapter: "in this chapter yet",
    now:
      mode === "audio"
        ? "in the recent narration"
        : snapshot.source === "sentence"
          ? "in this sentence"
          : "on this page",
  }
  const category =
    entityTypes.find((entry) => entry.type === type)?.label.toLowerCase() ??
    "entries"

  if (entity) {
    return (
      <XrayDetails
        key={entity.id}
        xray={xray}
        entity={entity}
        chapterLinks={chapterLinks}
        format={format}
        onBack={returnToList}
        onJump={jumpToSentence}
      />
    )
  }

  return (
    <View className="flex-1">
      <View className="border-border gap-3 border-b px-3 pt-2 pb-3">
        <ButtonGroup
          className="bg-secondary rounded-md"
          value={scope}
          onChange={(value: XrayScope) => {
            setScope(value)
            setLastXrayScope(value)
          }}
        >
          {scopes.map((value) => (
            <ButtonGroupButton
              key={value}
              value={value}
              className="h-10 min-w-0 flex-1 px-1 sm:h-10"
              accessibilityLabel={`X-Ray scope: ${labels[value]}`}
            >
              <Text className="text-sm font-medium" numberOfLines={1}>
                {labels[value]}
              </Text>
            </ButtonGroupButton>
          ))}
        </ButtonGroup>
        <View
          className="flex-row flex-wrap gap-2"
          accessibilityLabel="X-Ray entity types"
        >
          {entityTypes.map((entry) => {
            const selected = type === entry.type
            return (
              <Button
                key={entry.type}
                className={cn(
                  "h-9 flex-row items-center gap-1.5 rounded-full px-3 sm:h-9",
                  selected && "border-primary bg-primary/10",
                )}
                variant="outline"
                size="sm"
                hitSlop={{ top: 6, bottom: 6 }}
                accessibilityLabel={`Filter X-Ray: ${entry.label}`}
                accessibilityHint="Select again to show all types"
                accessibilityState={{ selected }}
                onPress={() => setType(selected ? null : entry.type)}
              >
                <Icon
                  as={xrayEntityTypeIcons[entry.type]}
                  size={14}
                  className={
                    selected ? "text-primary" : "text-muted-foreground"
                  }
                />
                <Text
                  className={cn(
                    "text-xs",
                    selected && "text-primary font-semibold",
                  )}
                  numberOfLines={1}
                >
                  {entry.label}
                </Text>
              </Button>
            )
          })}
          {mode === "text" && selectionBoundary === undefined && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto h-9 flex-row items-center gap-1.5 px-3 sm:h-9"
              accessibilityLabel="Refresh X-Ray for the current page"
              onPress={refresh}
            >
              <Icon as={RefreshCw} size={14} />
              <Text className="text-xs">Use current page</Text>
            </Button>
          )}
        </View>
      </View>
      <EntityList
        key={`${scope}:${type ?? "all"}`}
        className="flex-1"
        contentContainerClassName="pt-1"
        contentContainerStyle={{ paddingBottom }}
        data={scoped}
        estimatedItemSize={84}
        ItemSeparatorComponent={EntitySeparator}
        recycleItems
        renderScrollComponent={renderSheetScrollView}
        keyExtractor={(item) => String(item.id)}
        ListEmptyComponent={
          <Text className="text-muted-foreground px-6 py-8 text-center">
            {snapshot.source === "previous" && scope !== "book"
              ? "X-Ray couldn’t locate this page. Book so far includes only earlier sections."
              : `No ${category} ${emptyScope[scope]}.`}
          </Text>
        }
        renderItem={({ item }) => {
          const summary = getXrayEntitySummary(item)
          const countLabel = `${item.mentions.length}\u00a0${item.mentions.length === 1 ? "mention" : "mentions"}`
          return (
            <Button
              className="active:bg-secondary h-auto flex-row items-start justify-start gap-3 rounded-none px-3 py-3 sm:h-auto"
              variant="ghost"
              accessibilityLabel={`Open X-Ray for ${item.name}, ${xrayEntityTypeLabels[item.type]}, ${countLabel}`}
              onPress={() => setEntityId(item.id)}
            >
              <XrayTypeBadge type={item.type} />
              <View className="min-w-0 flex-1 gap-0.5">
                <View className="flex-row items-baseline justify-between gap-3">
                  <Text
                    className="min-w-0 flex-1 text-base font-semibold"
                    numberOfLines={1}
                  >
                    {item.name}
                  </Text>
                  <Text
                    className="text-muted-foreground shrink-0 text-xs"
                    numberOfLines={1}
                  >
                    {countLabel}
                  </Text>
                </View>
                {summary && (
                  <Text
                    className="text-muted-foreground text-sm leading-5 font-normal"
                    numberOfLines={2}
                  >
                    {item.description ? summary : `“${summary}”`}
                  </Text>
                )}
              </View>
            </Button>
          )
        }}
      />
    </View>
  )
}

function XrayDetails({
  xray,
  entity,
  chapterLinks,
  format,
  onBack,
  onJump,
}: {
  xray: Xray
  entity: XrayEntityView
  chapterLinks: (XrayChapterLink | null)[]
  format: "readaloud" | "ebook" | "audiobook"
  onBack: () => void
  onJump: (ordinal: number) => void
}) {
  const paddingBottom = useReaderFormSheetScrollPaddingBottom()
  const [newestFirst, setNewestFirst] = useState(true)
  const rows = useMemo(
    () => getXrayDetailRows({ xray, entity, chapterLinks, newestFirst }),
    [xray, entity, chapterLinks, newestFirst],
  )
  const names = useMemo(
    () => [entity.name, ...entity.aliases],
    [entity.name, entity.aliases],
  )
  const otherNames = entity.aliases.filter((alias) => alias !== entity.name)

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener(
        "hardwareBackPress",
        () => {
          onBack()
          return true
        },
      )
      return () => subscription.remove()
    }, [onBack]),
  )

  return (
    <View className="flex-1">
      <View className="border-border flex-row items-center justify-between gap-2 border-b px-2 py-1">
        <Button
          className="h-11 px-2 sm:h-11"
          variant="ghost"
          accessibilityLabel="Back to X-Ray list"
          onPress={onBack}
        >
          <Icon as={ArrowLeft} size={18} />
          <Text className="text-sm">All entries</Text>
        </Button>
        <Button
          className="h-11 px-2 sm:h-11"
          variant="ghost"
          accessibilityLabel={`Sorted ${newestFirst ? "newest" : "oldest"} first`}
          accessibilityHint={`Shows facts and mentions ${newestFirst ? "oldest" : "newest"} first`}
          onPress={() => setNewestFirst((value) => !value)}
        >
          <Icon as={ArrowUpDown} size={16} />
          <Text className="text-xs">
            {newestFirst ? "Newest first" : "Oldest first"}
          </Text>
        </Button>
      </View>
      <DetailList
        key={newestFirst ? "newest" : "oldest"}
        className="flex-1"
        contentContainerClassName="pt-1"
        contentContainerStyle={{ paddingBottom }}
        data={rows}
        estimatedItemSize={64}
        recycleItems
        renderScrollComponent={renderSheetScrollView}
        getItemType={(item) => item.kind}
        keyExtractor={(item) => item.key}
        ListHeaderComponent={
          <View className="gap-3 px-3 pt-3 pb-1">
            <View className="flex-row items-center gap-3">
              <XrayTypeBadge type={entity.type} size="header" />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text variant="h3">{entity.name}</Text>
                <Text className="text-muted-foreground text-xs">
                  {xrayEntityTypeLabels[entity.type]}
                  {" · "}
                  {entity.mentions.length}{" "}
                  {entity.mentions.length === 1 ? "mention" : "mentions"} so far
                </Text>
              </View>
            </View>
            {!!otherNames.length && (
              <Text className="text-muted-foreground text-sm">
                Also called {otherNames.join(", ")}
              </Text>
            )}
            {entity.description && (
              <Text className="text-base leading-6">{entity.description}</Text>
            )}
          </View>
        }
        renderItem={({ item }) => {
          if (item.kind === "section") {
            return (
              <View className="border-border mt-3 flex-row items-center gap-1.5 border-t px-3 pt-4 pb-1">
                <Icon
                  as={item.key === "facts" ? ListChecks : TextQuote}
                  size={16}
                  className="text-muted-foreground"
                />
                <Text
                  className="text-muted-foreground min-w-0 flex-1 text-sm"
                  accessibilityRole="header"
                >
                  {item.title}
                </Text>
                <Text className="text-muted-foreground text-xs">
                  {item.count}
                </Text>
              </View>
            )
          }
          if (item.kind === "chapter") {
            return (
              <View className="flex-row items-baseline justify-between gap-3 px-3 pt-4 pb-1">
                <Text
                  className="min-w-0 flex-1 text-xs font-semibold"
                  accessibilityRole="header"
                  numberOfLines={1}
                >
                  {item.title}
                </Text>
                <Text className="text-muted-foreground text-xs">
                  {item.count}
                </Text>
              </View>
            )
          }
          const canJump =
            format !== "audiobook" &&
            !!chapterLinks[chapterIndexOf(xray, item.ordinal)]?.type
          const jumpProps = {
            variant: "ghost",
            disabled: !canJump,
            accessibilityHint: canJump
              ? "Opens this passage in the book"
              : "This passage is not available in the open edition",
            onPress: () => onJump(item.ordinal),
          } as const
          if (item.kind === "fact") {
            return (
              <Button
                {...jumpProps}
                className="active:bg-secondary h-auto flex-row items-start justify-start gap-3 rounded-none px-3 py-2.5 sm:h-auto"
                accessibilityLabel={`${item.text} Source: ${item.source}`}
              >
                <View className="min-w-0 flex-1 gap-1">
                  <Text className="text-sm leading-5 font-normal">
                    “{item.text}”
                  </Text>
                  <Text className="text-muted-foreground text-xs">
                    {canJump ? "Open passage" : "Source"} · {item.source}
                  </Text>
                </View>
                {canJump && (
                  <Icon
                    as={ChevronRight}
                    size={16}
                    className="text-muted-foreground mt-0.5"
                  />
                )}
              </Button>
            )
          }
          return (
            <Button
              {...jumpProps}
              className="active:bg-secondary h-auto items-stretch justify-start rounded-none px-3 py-1.5 sm:h-auto"
              accessibilityLabel={`Go to mention: ${item.text}`}
            >
              <View className="border-border min-w-0 flex-1 border-l-2 py-0.5 pl-3">
                <Text className="text-sm leading-5 font-normal">
                  {splitXrayNames(item.text, names).map((part, index) =>
                    part.name ? (
                      <Text key={index} className="text-sm font-semibold">
                        {part.text}
                      </Text>
                    ) : (
                      part.text
                    ),
                  )}
                </Text>
              </View>
            </Button>
          )
        }}
      />
    </View>
  )
}
