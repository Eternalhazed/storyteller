import deepmerge from "deepmerge"
import { useKeepAwake } from "expo-keep-awake"
import { Tabs, useRouter } from "expo-router"
import { useVerticalBarEdgeIOS } from "expo-status-bar"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  Alert,
  AppState,
  BackHandler,
  DeviceEventEmitter,
  Platform,
  StatusBar,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { type BookWithRelations } from "@/database/books"
import { deepEquals } from "@/deepEquals"
import { useColorTheme } from "@/hooks/useColorTheme"
import { useIsFocused } from "@/hooks/useIsFocused"
import { usePassageNavigation } from "@/hooks/usePassageSurface"
import { useXrayReader } from "@/hooks/useXrayReader"
import { useSpansFold } from "@/lib/pose"
import { cn } from "@/lib/utils"
import { logger } from "@/logger"
import { EPUBView } from "@/modules/readium"
import { narrationCue } from "@/modules/readium/src/narrationCue"
import {
  type EPUBViewRef,
  type ReadiumLocator,
} from "@/modules/readium/src/Readium.types"
import {
  bookDoubleTapped,
  bookLocatorChanged,
  readerArrivalReported,
} from "@/store/actions"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import {
  localApi,
  useGetBookBookmarksQuery,
  useGetBookHighlightsQuery,
  useGetBookPreferencesQuery,
  useGetGlobalPreferencesQuery,
  useUpdateGlobalPreferenceMutation,
} from "@/store/localApi"
import { getCustomFontUrl } from "@/store/persistence/fonts"
import { getIsPlaying } from "@/store/selectors/bookshelfSelectors"
import { getShouldKeepReaderAwake } from "@/store/selectors/sleepTimerSelectors"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import {
  getReaderViewportLocator,
  isMoving,
  passageSlice,
} from "@/store/slices/passageSlice"
import { type XraySelection } from "@/store/xraySelection"
import { type UUID } from "@/uuid"

import { BackButton } from "./BackButton"
import { DefinitionPopover } from "./DefinitionPopover"
import { LoadingView } from "./LoadingView"
import { MiniPlayer } from "./MiniPlayer"
import { SelectionMenu } from "./SelectionMenu"
import { Toolbar } from "./Toolbar"
import { XrayPopover } from "./XrayPopover"
import { appearance, readerStyle } from "./readingAppearance"
import { NavigationReturnControl } from "./toolbarItems/navigation/NavigationReturnControl"
import { Group } from "./ui/Group"
import { HideableView } from "./ui/HideableView"
import { Text } from "./ui/text"

type Props = {
  book: BookWithRelations
  format: "readaloud" | "ebook"
  locator: ReadiumLocator
}

const forwardNavKeyCodes = [93, 117]
const backwardNavKeyCodes = [92]

const barRowHeight = 52

function EpubKeepAwake() {
  useKeepAwake()
  return null
}

export function Epub({ book, format, locator }: Props) {
  const shouldKeepAwake = useAppSelector(getShouldKeepReaderAwake)

  const { foreground, background } = useColorTheme()
  const insets = useSafeAreaInsets()
  // Keep the reader's top gutter when hiding the status bar with its controls.
  const [maxTopInset, setMaxTopInset] = useState(insets.top)
  if (insets.top > maxTopInset) setMaxTopInset(insets.top)
  const railEdge = useVerticalBarEdgeIOS()
  const railWidth =
    railEdge === "leading"
      ? insets.left
      : railEdge === "trailing"
        ? insets.right
        : 0
  const rail = railEdge !== null && railWidth > 0
  const inlineBar = useSpansFold() && !rail
  const [activeBookmarkIds, setActiveBookmarkIds] = useState<UUID[]>([])

  const {
    data: bookPreferences,
    isLoading: isLoadingBookPreferences,
    isUninitialized: isBookPreferencesUnitialized,
  } = useGetBookPreferencesQuery({ uuid: book.uuid })

  const {
    data: globalPreferences,
    isLoading: isLoadingGlobalPreferences,
    isUninitialized: isGlobalPreferencesUninitialized,
  } = useGetGlobalPreferencesQuery()

  const [updateGlobalPreference] = useUpdateGlobalPreferenceMutation()

  const isLoadingPreferences =
    isLoadingBookPreferences || isLoadingGlobalPreferences
  const isPreferencesUninitialized =
    isBookPreferencesUnitialized || isGlobalPreferencesUninitialized

  const preferences = useMemo(
    () =>
      bookPreferences
        ? globalPreferences && deepmerge(globalPreferences, bookPreferences)
        : globalPreferences,
    [globalPreferences, bookPreferences],
  )
  const hideStatusbar = preferences?.hideStatusbar
  const topInset = hideStatusbar?.enabled ? maxTopInset : insets.top

  const { data: highlights } = useGetBookHighlightsQuery({
    bookUuid: book.uuid,
  })

  const { data: bookmarks } = useGetBookBookmarksQuery({
    bookUuid: book.uuid,
  })
  const activeBookmarks =
    bookmarks?.filter((bookmark) =>
      activeBookmarkIds.includes(bookmark.uuid),
    ) ?? []
  const getBookmarkPage = async () => {
    const page = await epubViewRef.current?.getBookmarkPage()
    if (page) setActiveBookmarkIds(page.activeBookmarkIds)
    return page ?? null
  }
  const readerBookmarkPage =
    Platform.OS === "android" ? getBookmarkPage : undefined

  const customFonts = preferences?.customFonts

  const [selection, setSelection] = useState<{
    x: number
    y: number
    highlightUuid?: UUID
  } | null>(null)
  const [definition, setDefinition] = useState<{
    term: string
    x: number
    y: number
  } | null>(null)
  const [xrayCard, setXrayCard] = useState<
    (XraySelection & { x: number; y: number }) | null
  >(null)
  const [toolbarHeight, setToolbarHeight] = useState(0)
  const [passageExcerpt, setPassageExcerpt] = useState<string | null>(null)
  const [externalLookup, setExternalLookup] = useState(false)
  const [narrationDirection, setNarrationDirection] = useState<
    "ahead" | "behind" | null
  >(null)
  const isFocused = useIsFocused()
  const narratedReader = Platform.OS === "android" && format === "readaloud"

  useEffect(() => {
    if (!narratedReader) return
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setExternalLookup(false)
    })
    const focusSubscription = AppState.addEventListener("focus", () =>
      setExternalLookup(false),
    )
    return () => {
      subscription.remove()
      focusSubscription.remove()
    }
  }, [narratedReader])

  const closeSelection = () => {
    setSelection(null)
    // Drop the WebView's selection handles too; otherwise they linger after
    // an action and float above the definition popover.
    void epubViewRef.current?.clearSelection()
  }

  const dispatch = useAppDispatch()

  useEffect(() => {
    if (!hideStatusbar?.enabled) return

    StatusBar.setHidden(!preferences?.showReaderUi)

    return () => {
      StatusBar.setHidden(false)
    }
  }, [hideStatusbar?.enabled, preferences?.showReaderUi])

  const epubViewRef = useRef<EPUBViewRef | null>(null)
  useXrayReader(book.uuid, format, epubViewRef)
  const displayed = useRef<{
    bookUuid: UUID
    locator: ReadiumLocator
  } | null>(null)

  const passageContext = {
    bookUuid: book.uuid,
    format,
    surface: "text",
  } as const
  const navigation = usePassageNavigation(passageContext)
  const move = navigation?.move
  const preview = navigation?.preview ?? false
  const detached = !!navigation?.detached
  // Read the preview and the saved position from the same store snapshot.
  // On Continue, the parent can still be rendering the old bookmark when
  // preview mode ends. Echoing that prop makes Android jump back and save it.
  const selectBook = useMemo(
    () => localApi.endpoints.getBook.select({ uuid: book.uuid }),
    [book.uuid],
  )
  const viewportLocator = useAppSelector(
    (state) =>
      getReaderViewportLocator(state.passage.navigation, passageContext) ??
      selectBook(state).data?.position?.locator ??
      locator,
  )

  const startFromHere = (sentence: ReadiumLocator) => {
    dispatch(
      passageSlice.actions.jump({
        ...passageContext,
        purpose: "play-here",
        target: { locator: sentence },
        origin: viewportLocator,
      }),
    )
  }

  const displayMove = move?.state === "display" ? move : null
  const displayTarget =
    displayMove && "locator" in displayMove.target
      ? displayMove.target.locator
      : null
  const displayId = displayMove?.id
  const displayPurpose = displayMove?.purpose
  const displayExcerpt = displayMove?.excerpt
  const markMention = displayMove?.markMention ?? false

  useEffect(() => {
    const viewer = epubViewRef.current
    if (!isFocused || !displayTarget || !displayId || !viewer) return
    let active = true
    async function navigate(target: ReadiumLocator) {
      if (!viewer || !displayId) return
      const purpose = displayPurpose
      const id = displayId
      const live =
        purpose === "reveal-narration" || purpose === "resume-narration"
      try {
        const arrived =
          Platform.OS === "android"
            ? await viewer.navigateAndroidPassage(
                target,
                live
                  ? "live"
                  : purpose === "play-here"
                    ? "here"
                    : purpose === "chapter"
                      ? "follow"
                      : purpose === "return"
                        ? "return"
                        : "reference",
                markMention,
              )
            : await viewer.navigateToReference(target, purpose === "play-here")
        const sentence =
          arrived && narratedReader && purpose === "chapter"
            ? await viewer.getNarrationViewportStart(target)
            : null
        if (!active) return
        if (sentence)
          dispatch(
            passageSlice.actions.displayLocatorResolved({
              id,
              locator: sentence,
            }),
          )
        if (arrived) {
          setPassageExcerpt(displayExcerpt ?? null)
          setNarrationDirection(null)
        }
        dispatch(readerArrivalReported({ id, arrived }))
      } catch {
        if (active) dispatch(readerArrivalReported({ id, arrived: false }))
      }
    }
    void navigate(displayTarget)
    return () => {
      active = false
    }
  }, [
    dispatch,
    isFocused,
    displayId,
    displayPurpose,
    displayTarget,
    displayExcerpt,
    markMention,
    narratedReader,
    isLoadingPreferences,
    isPreferencesUninitialized,
  ])

  useEffect(() => {
    if (!passageExcerpt) return
    const timer = setTimeout(() => setPassageExcerpt(null), 4000)
    return () => clearTimeout(timer)
  }, [passageExcerpt])

  const getCurrentSelection =
    useCallback(async (): Promise<ReadiumLocator | null> => {
      try {
        // Android opens the toolbar before the reader finishes changing the range.
        return (await epubViewRef.current?.getCurrentSelection()) ?? null
      } catch {
        logger.error("Failed to read the current EPUB selection")
        return null
      }
    }, [])

  const isPlaying = useAppSelector(getIsPlaying)

  const floatingToolbar = preferences?.floatingToolbar
  const { width } = useWindowDimensions()
  const [sheetTop, setSheetTop] = useState<number>()
  useEffect(() => {
    if (format !== "readaloud") return
    const listener = DeviceEventEmitter.addListener(
      `storyteller:appearance:${book.uuid}`,
      setSheetTop,
    )
    return () => listener.remove()
  }, [book.uuid, format])
  const page = useMemo(
    () => globalPreferences && appearance(globalPreferences, bookPreferences),
    [globalPreferences, bookPreferences],
  )
  const styleJson = useMemo(
    () =>
      page &&
      readerStyle(
        page,
        width - insets.left - insets.right,
        detached || preview ? undefined : sheetTop,
      ),
    [page, width, insets.left, insets.right, detached, preview, sheetTop],
  )
  const readerPaddingTop =
    (floatingToolbar ? topInset : 0) + (page?.layout.marginTop ?? 0)
  // Selection events are relative to the reader view, not this screen.
  const selectionX = (selection?.x ?? 0) + insets.left
  const selectionY =
    (selection?.y ?? 0) +
    readerPaddingTop +
    (floatingToolbar || rail ? 0 : toolbarHeight)

  useEffect(() => {
    if (
      Platform.OS !== "android" ||
      !isFocused ||
      (!selection && !definition && !xrayCard)
    )
      return
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (xrayCard) setXrayCard(null)
      else if (definition) setDefinition(null)
      else {
        setSelection(null)
        void epubViewRef.current?.clearSelection()
      }
      return true
    })
    return () => back.remove()
  }, [isFocused, selection, definition, xrayCard])

  const showingFootnote = useAppSelector(
    (state) => state.bookshelf.footnoteContent !== null,
  )

  const router = useRouter()

  useEffect(() => {
    const listener = DeviceEventEmitter.addListener(
      "storyteller:keydown",
      (event) => {
        if (forwardNavKeyCodes.includes(event.keyCode)) {
          epubViewRef.current?.goForward()
        } else if (backwardNavKeyCodes.includes(event.keyCode)) {
          epubViewRef.current?.goBackward()
        }
      },
    )

    return () => listener.remove()
  }, [])

  if (
    isLoadingPreferences ||
    isPreferencesUninitialized ||
    !page ||
    !styleJson
  ) {
    return (
      <View className="bg-background flex-1">
        {shouldKeepAwake && <EpubKeepAwake />}
        <LoadingView />
      </View>
    )
  }

  return (
    <View className="bg-background flex-1">
      {shouldKeepAwake && <EpubKeepAwake />}
      {showingFootnote && (
        <TouchableOpacity
          className="absolute top-0 right-0 bottom-0 left-0 z-100"
          onPress={() => {
            if (!showingFootnote) return
            router.dismiss()
          }}
        />
      )}
      <Tabs.Screen options={{ tabBarStyle: { display: "none" } }} />
      {rail ? (
        <View
          pointerEvents="box-none"
          className="absolute top-0 bottom-0 z-3 mr-1 flex-col items-center justify-end pb-26"
          style={{
            width: railWidth,
            ...(railEdge === "trailing" ? { right: 0 } : { left: 0 }),
          }}
        >
          <HideableView
            hidden={!preferences?.showReaderUi}
            className="items-center gap-1"
          >
            <BackButton />
            <Toolbar
              mode="text"
              activeBookmarks={activeBookmarks}
              readerBookmarkPage={readerBookmarkPage}
              vertical
            />
          </HideableView>
        </View>
      ) : (
        <HideableView hidden={!preferences?.showReaderUi} className="relative">
          <Group
            className={cn(
              "px-safe-or-4 z-3 flex-row items-center",
              inlineBar ? "gap-4" : "justify-between",
              {
                "bg-background border-b-foreground absolute right-0 left-0 border-b":
                  floatingToolbar,
              },
            )}
            style={{
              paddingTop: inlineBar
                ? Math.max(0, topInset - barRowHeight)
                : topInset,
            }}
            onLayout={(event) => {
              setToolbarHeight(event.nativeEvent.layout.height)
            }}
          >
            <BackButton />
            <Toolbar
              mode="text"
              activeBookmarks={activeBookmarks}
              readerBookmarkPage={readerBookmarkPage}
            />
          </Group>
        </HideableView>
      )}
      {selection && (
        <SelectionMenu
          bookUuid={book.uuid}
          x={selectionX}
          y={selectionY}
          getCurrentSelection={getCurrentSelection}
          existingHighlight={selection.highlightUuid ?? null}
          onClose={closeSelection}
          onExternalLookupStart={() => {
            setExternalLookup(true)
            closeSelection()
          }}
          onExternalLookupFailure={() => setExternalLookup(false)}
          onPlayFromHere={
            narratedReader && !isMoving(move)
              ? async (highlight) => {
                  try {
                    const sentence =
                      await epubViewRef.current?.getNarrationSelectionStart(
                        highlight,
                      )
                    if (sentence) {
                      startFromHere(sentence)
                      closeSelection()
                      return
                    }
                  } catch (error) {
                    logger.warn(
                      "Could not locate the selected narration sentence",
                      error,
                    )
                  }
                  Alert.alert(
                    "No narration here",
                    "Select text that has narration and try again.",
                  )
                }
              : undefined
          }
          onFindInBook={
            Platform.OS === "android"
              ? (query) => {
                  closeSelection()
                  router.push({
                    pathname: "/navigation-menu/search",
                    params: {
                      uuid: book.uuid,
                      format,
                      mode: "text",
                      query: query.slice(0, 512),
                    },
                  })
                }
              : undefined
          }
          onDefine={(term) => {
            setDefinition({ term, x: selectionX, y: selectionY })
            closeSelection()
          }}
          onXray={(result) => {
            setDefinition(null)
            setXrayCard({ ...result, x: selectionX, y: selectionY })
            closeSelection()
          }}
        />
      )}
      {definition && (
        <DefinitionPopover
          term={definition.term}
          x={definition.x}
          y={definition.y}
          onClose={() => setDefinition(null)}
        />
      )}
      {xrayCard && (
        <XrayPopover
          entity={xrayCard.entity}
          x={xrayCard.x}
          y={xrayCard.y}
          onClose={() => setXrayCard(null)}
          onAllMentions={() => {
            router.push({
              pathname: "/navigation-menu/xray",
              params: {
                uuid: book.uuid,
                format,
                mode: "text",
                entityId: String(xrayCard.entity.id),
                selectionBoundary: String(xrayCard.boundary),
              },
            })
            setXrayCard(null)
          }}
        />
      )}
      <View
        className="z-1 flex-1"
        style={{
          backgroundColor: background,
          paddingLeft: insets.left,
          paddingRight: insets.right,
          paddingTop: readerPaddingTop,
          paddingBottom:
            (floatingToolbar ? Math.max(insets.bottom, 8) : 0) +
            (page.layout.marginBottom ?? 0),
        }}
      >
        <EPUBView
          ref={epubViewRef}
          style={{ flex: 1 }}
          bookUuid={book.uuid}
          narrationEnabled={format === "readaloud"}
          narrationNavigationHeld={preview || isMoving(move)}
          cueScript={narrationCue}
          readingStyle={styleJson}
          {...(narratedReader && {
            narrationDetached: detached,
            narrationSuspended:
              !!selection || !!definition || !!xrayCard || externalLookup,
            onReaderMovement: ({ nativeEvent }) => {
              if (nativeEvent.detached)
                dispatch(
                  passageSlice.actions.narrationDetached({
                    context: passageContext,
                    locator: nativeEvent.locator,
                  }),
                )
            },
            onNarrationFollowChange: ({ nativeEvent }) => {
              if (nativeEvent.kind === "protected") {
                dispatch(
                  passageSlice.actions.narrationProtectionStarted(
                    passageContext,
                  ),
                )
                return
              }
              setNarrationDirection(nativeEvent.direction ?? null)
              dispatch(
                passageSlice.actions.narrationViewportMeasured({
                  context: passageContext,
                  locator: nativeEvent.locator,
                  released: nativeEvent.kind === "released",
                  ...(nativeEvent.sentenceVisible !== undefined && {
                    sentenceVisible: nativeEvent.sentenceVisible,
                  }),
                }),
              )
            },
          })}
          locator={viewportLocator}
          highlights={highlights ?? []}
          {...(Platform.OS === "android"
            ? {
                pageBookmarks: bookmarks ?? [],
                onBookmarkPageChanged: (event) => {
                  setActiveBookmarkIds(event.nativeEvent.activeBookmarkIds)
                },
              }
            : {
                bookmarks: bookmarks?.map((bookmark) => bookmark.locator) ?? [],
                onBookmarksActivate: (event) => {
                  const activeLocators = event.nativeEvent.activeBookmarks
                  // Stored locators can carry fields like target or timestamp
                  // that the iOS view drops when round-tripping a locator.
                  setActiveBookmarkIds(
                    bookmarks
                      ?.filter((bookmark) =>
                        activeLocators.some(
                          (locator) =>
                            locator.href === bookmark.locator.href &&
                            deepEquals(
                              locator.locations,
                              bookmark.locator.locations,
                            ),
                        ),
                      )
                      .map((bookmark) => bookmark.uuid) ?? [],
                  )
                },
              })}
          fontScale={preferences?.typography?.scale}
          lineHeight={preferences?.typography?.lineHeight}
          textAlign={preferences?.typography?.alignment}
          fontFamily={preferences?.typography?.fontFamily}
          marginLeft={page.layout.marginLeft ?? 0}
          marginRight={page.layout.marginRight ?? 0}
          readaloudColor={
            page.readaloudColor === "yellow" ? "#ffff00" : page.readaloudColor
          }
          readaloudDecoratorStyle={page.readaloudDecoratorStyle}
          scrollMode={preferences?.layout.scroll ?? false}
          colorTheme={{ foreground, background }}
          customFonts={customFonts?.map((font) => ({
            ...font,
            uri: getCustomFontUrl(font.filename),
          }))}
          onHighlightTap={(event) => {
            setSelection({
              x: event.nativeEvent.x,
              y: event.nativeEvent.y,
              highlightUuid: event.nativeEvent.decoration,
            })
          }}
          onLocatorChange={(event) => {
            if (format === "readaloud")
              displayed.current = {
                bookUuid: book.uuid,
                locator: event.nativeEvent,
              }
            dispatch(
              bookLocatorChanged({
                bookUuid: book.uuid,
                locator: event.nativeEvent,
                timestamp: Date.now(),
              }),
            )
          }}
          onMiddleTouch={() => {
            updateGlobalPreference({
              name: "showReaderUi",
              value: !preferences?.showReaderUi,
            })
          }}
          onDoubleTouch={(event) => {
            if (
              format !== "readaloud" ||
              !isFocused ||
              selection ||
              definition ||
              xrayCard ||
              externalLookup ||
              showingFootnote
            )
              return
            const current = displayed.current
            dispatch(
              bookDoubleTapped({
                bookUuid: book.uuid,
                locator: event.nativeEvent,
                origin:
                  current?.bookUuid === book.uuid
                    ? current.locator
                    : viewportLocator,
              }),
            )
          }}
          onSelection={(event) => {
            if ("cleared" in event.nativeEvent) {
              setSelection((current) =>
                current?.highlightUuid ? current : null,
              )
            } else {
              const { x, y } = event.nativeEvent
              setSelection({ x, y })
            }
          }}
          onShowFootnote={(event) => {
            dispatch(
              bookshelfSlice.actions.footnoteOpened({
                content: event.nativeEvent.content,
              }),
            )
          }}
          isPlaying={isPlaying && (!preview || narratedReader)}
        />
        <View
          pointerEvents="box-none"
          className="absolute right-4 left-4 z-4 items-end"
          style={{
            left: insets.left + 12,
            right: insets.right + 12,
            bottom:
              (floatingToolbar || !preferences?.showReaderUi
                ? insets.bottom
                : 0) + (floatingToolbar && preferences?.showReaderUi ? 76 : 8),
          }}
        >
          {passageExcerpt && (preview || detached) && !move && (
            <View
              accessibilityLiveRegion="polite"
              className="bg-background border-border mb-2 max-w-md rounded-lg border px-3 py-2"
            >
              <Text className="text-muted-foreground text-xs">
                X-Ray passage
              </Text>
              <Text numberOfLines={3}>{passageExcerpt}</Text>
            </View>
          )}
          <NavigationReturnControl
            bookUuid={book.uuid}
            format={format}
            surface="text"
            placement="reader"
            narrationLocator={narratedReader ? locator : undefined}
            narrationDirection={narrationDirection}
            onPlayFromHere={
              narratedReader
                ? async () => {
                    try {
                      const viewer = epubViewRef.current
                      const sentence =
                        (viewportLocator.locations?.searchMatchLength
                          ? await viewer?.getNarrationSelectionStart(
                              viewportLocator,
                            )
                          : null) ??
                        (await viewer?.getNarrationViewportStart(null))
                      if (sentence) {
                        startFromHere(sentence)
                        return
                      }
                    } catch (error) {
                      logger.warn(
                        "Could not locate the visible narration sentence",
                        error,
                      )
                    }
                    Alert.alert(
                      "No narration on this page",
                      "Turn to a page that has narration and try again.",
                    )
                  }
                : undefined
            }
          />
        </View>
      </View>
      <MiniPlayer
        floatingToolbar={floatingToolbar ?? false}
        hidden={!preferences?.showReaderUi}
        book={book}
        format={format}
      />
    </View>
  )
}
