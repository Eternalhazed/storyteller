import { Search } from "lucide-react-native"
import { Fragment, useEffect, useMemo, useRef, useState } from "react"
import {
  ActivityIndicator,
  Keyboard,
  type ScrollViewInstance,
  View,
} from "react-native"
import { ScrollView } from "react-native-gesture-handler"

import { useReaderFormSheetScrollPaddingBottom } from "@/components/toolbarItems/readerFormSheetLayout"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { Text } from "@/components/ui/text"
import { usePassageNavigation } from "@/hooks/usePassageSurface"
import { logger } from "@/logger"
import { Storyteller } from "@/modules/readium"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import {
  type EpubSearchResult,
  type EpubSearchScope,
} from "@/modules/readium/src/ReadiumModule"
import { useAppDispatch } from "@/store/appState"
import { useGetBookQuery } from "@/store/localApi"
import { recentPositionKey } from "@/store/recentPositions"
import {
  getBookSearchAnchors,
  isMoving,
  passageSlice,
} from "@/store/slices/passageSlice"
import { type UUID } from "@/uuid"

type Props = {
  bookUuid: UUID
  format: "ebook" | "readaloud"
  initialQuery?: string | undefined
  onClose: () => void
}

type SearchRequest = {
  query: string
  scope: EpubSearchScope
  boundary: ReadiumLocator | null
  chapter: ReadiumLocator | null
}

const scopes: { value: EpubSearchScope; label: string }[] = [
  { value: "read", label: "What I’ve read" },
  { value: "chapter", label: "Current chapter" },
  { value: "entire", label: "Entire book" },
]

export function FindInBook(props: Props) {
  const { bookUuid, format } = props
  const { currentData: book, isLoading } = useGetBookQuery({ uuid: bookUuid })
  const key = book && recentPositionKey({ bookUuid, format }, book)
  if (!book || !key) {
    return (
      <Text className="text-muted-foreground p-4">
        {isLoading ? "Opening book…" : "This book is unavailable."}
      </Text>
    )
  }
  return (
    <FindInBookContent
      key={key}
      {...props}
      saved={book.position?.locator ?? null}
    />
  )
}

function FindInBookContent({
  bookUuid,
  format,
  initialQuery,
  onClose,
  saved,
}: Props & { saved: ReadiumLocator | null }) {
  const dispatch = useAppDispatch()
  const context = { bookUuid, format, surface: "text" } as const
  const navigation = usePassageNavigation(context)
  const { boundary, chapter } = getBookSearchAnchors(navigation, saved)
  const start = initialQuery?.trim().slice(0, 512) ?? ""
  const [query, setQuery] = useState(start)
  const [scope, setScope] = useState<EpubSearchScope>("read")
  const [request, setRequest] = useState<SearchRequest | null>(() =>
    start ? { query: start, scope: "read", boundary, chapter } : null,
  )
  const [response, setResponse] = useState<{
    request: SearchRequest
    result: EpubSearchResult | null
  } | null>(null)
  const [pageState, setPageState] = useState<{
    request: SearchRequest
    failed: boolean
  } | null>(null)
  const paddingBottom = useReaderFormSheetScrollPaddingBottom()
  const list = useRef<ScrollViewInstance>(null)
  const current =
    response?.request === request && request?.query === query.trim()
      ? response
      : null
  const result = current?.result
  const matches = useMemo(
    () => result?.hits.map(({ locator }) => locator),
    [result],
  )
  const busy = isMoving(navigation?.move)

  useEffect(() => {
    if (!request) return
    let active = true
    void Storyteller.searchEpub(
      bookUuid,
      request.query,
      request.scope,
      request.boundary,
      request.chapter,
      null,
    ).then(
      (result) => {
        if (active) setResponse({ request, result })
      },
      (error: unknown) => {
        if (!active) return
        logger.warn("Could not search the local EPUB", error)
        setResponse({ request, result: null })
      },
    )
    return () => {
      active = false
    }
  }, [bookUuid, request])

  function submit(nextScope = scope) {
    const text = query.trim()
    Keyboard.dismiss()
    list.current?.scrollTo({ y: 0, animated: false })
    setRequest(
      text ? { query: text, scope: nextScope, boundary, chapter } : null,
    )
  }

  async function loadMore() {
    if (!current || !result?.next) return
    const previousRequest = current.request
    setPageState({ request: previousRequest, failed: false })
    try {
      const page = await Storyteller.searchEpub(
        bookUuid,
        previousRequest.query,
        previousRequest.scope,
        previousRequest.boundary,
        previousRequest.chapter,
        result.next,
      )
      setResponse((previous) =>
        previous?.request === previousRequest && previous.result
          ? {
              request: previousRequest,
              result: {
                ...page,
                positionLimited:
                  previous.result.positionLimited || page.positionLimited,
                hits: [...previous.result.hits, ...page.hits],
              },
            }
          : previous,
      )
      setPageState((state) =>
        state?.request === previousRequest ? null : state,
      )
    } catch (error) {
      logger.warn("Could not load more EPUB matches", error)
      setPageState((state) =>
        state?.request === previousRequest
          ? { request: previousRequest, failed: true }
          : state,
      )
    }
  }

  function open(index: number) {
    const locator = matches?.[index]
    const origin = saved ?? boundary
    if (!matches || !locator || !origin || busy) return
    dispatch(
      passageSlice.actions.jump({
        ...context,
        purpose: "reference",
        origin,
        target: { locator },
        markMention: true,
        search: { matches, index },
      }),
    )
    Keyboard.dismiss()
    onClose()
  }

  const validRequest = request?.query === query.trim()
  return (
    <View className="flex-1">
      <View className="border-border gap-2 border-b px-3 py-2">
        <View className="flex-row items-center gap-2">
          <Input
            accessibilityLabel="Find in book"
            className="min-w-0 flex-1"
            placeholder="Find in book"
            autoCorrect={false}
            returnKeyType="search"
            maxLength={512}
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={() => submit()}
          />
          <Button
            accessibilityLabel="Search"
            size="icon"
            disabled={!query.trim()}
            onPress={() => submit()}
          >
            <Icon as={Search} className="text-primary-foreground" />
          </Button>
        </View>
        <View
          accessibilityLabel="Search scope"
          className="flex-row flex-wrap gap-1"
        >
          {scopes.map(({ value, label }) => (
            <Button
              key={value}
              variant={value === scope ? "secondary" : "ghost"}
              className="h-auto min-h-11 px-2"
              accessibilityState={{ selected: value === scope }}
              onPress={() => {
                if (value === scope) return
                setScope(value)
                submit(value)
              }}
            >
              <Text className="text-xs font-medium">{label}</Text>
            </Button>
          ))}
        </View>
        {scope === "entire" && (
          <Text className="text-muted-foreground text-xs">
            Entire book results may contain spoilers.
          </Text>
        )}
      </View>
      <ScrollView
        ref={list}
        className="flex-1"
        contentContainerStyle={{ paddingBottom }}
        keyboardShouldPersistTaps="handled"
      >
        {result?.positionLimited && (
          <Text className="text-muted-foreground px-4 pt-3 text-xs">
            Your saved position doesn’t include an exact text location in this
            chapter. Results only include text safely before it.
          </Text>
        )}
        {validRequest && !current ? (
          <View
            className="flex-row items-center justify-center gap-2 p-6"
            accessibilityLiveRegion="polite"
          >
            <ActivityIndicator />
            <Text>Searching this book…</Text>
          </View>
        ) : current?.result === null ? (
          <View className="items-center gap-2 p-4">
            <Text accessibilityLiveRegion="polite">
              Couldn’t search this book.
            </Text>
            <Button variant="outline" onPress={() => submit()}>
              <Text>Try again</Text>
            </Button>
          </View>
        ) : result?.hits.length ? (
          <>
            <Text
              className="text-muted-foreground px-4 pt-3 text-xs"
              accessibilityLiveRegion="polite"
            >
              {result.hits.length}{" "}
              {result.hits.length === 1 ? "match" : "matches"}
              {result.next ? " loaded" : ""}
            </Text>
            {result.hits.map((hit, index) => (
              <Fragment
                key={`${hit.group}:${hit.locator.locations?.textStart ?? index}`}
              >
                {result.hits[index - 1]?.group !== hit.group && (
                  <Text
                    accessibilityRole="header"
                    className="px-4 pt-4 pb-1 font-semibold"
                  >
                    {hit.locator.title ?? "Section"}
                  </Text>
                )}
                <Button
                  variant="ghost"
                  className="h-auto min-h-12 items-start justify-start px-4 py-2"
                  disabled={!saved || busy}
                  accessibilityHint="Preview this passage without changing your place"
                  onPress={() => open(index)}
                >
                  <Text className="min-w-0 flex-1 text-sm">
                    {hit.before ? `…${hit.before}` : ""}
                    <Text className="text-primary font-bold">{hit.match}</Text>
                    {hit.after ? `${hit.after}…` : ""}
                  </Text>
                </Button>
              </Fragment>
            ))}
            {result.next && (
              <View className="items-center gap-2 p-4">
                {pageState?.request === request && pageState.failed && (
                  <Text accessibilityLiveRegion="polite">
                    Couldn’t load more matches.
                  </Text>
                )}
                <Button
                  variant="outline"
                  disabled={pageState?.request === request && !pageState.failed}
                  onPress={() => void loadMore()}
                >
                  <Text>
                    {pageState?.request === request
                      ? pageState.failed
                        ? "Try again"
                        : "Loading matches…"
                      : "Load more matches"}
                  </Text>
                </Button>
              </View>
            )}
          </>
        ) : result ? (
          <Text
            className="text-muted-foreground p-4 text-center"
            accessibilityLiveRegion="polite"
          >
            {scope === "entire"
              ? "No matches in this book."
              : "No matches within the selected scope and your saved reading position."}
          </Text>
        ) : (
          <Text className="text-muted-foreground p-4 text-center">
            Search for a word or phrase in this book.
          </Text>
        )}
      </ScrollView>
    </View>
  )
}
