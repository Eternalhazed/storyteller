import { type RequestView } from "@storyteller/web/src/requests/http"
import { Link, useFocusEffect, useRouter } from "expo-router"
import { skipToken } from "@reduxjs/toolkit/query"
import {
  BookOpen,
  Download,
  EllipsisVertical,
  Headphones,
} from "lucide-react-native"
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react"
import { View, useWindowDimensions } from "react-native"

import { type BookWithRelations } from "@/database/books"
import { useAppDispatch } from "@/store/appState"
import {
  localApi,
  useDownloadBookMutation,
  useGetBookQuery,
} from "@/store/localApi"
import {
  RETRY_NARRATION_SYNC_LABEL,
  narrationRetryErrorMessage,
} from "@/store/readaloudRepairState"
import { getRequestCard, REQUEST_FORMAT_LABEL } from "@/store/requestCard"
import { requestErrorMessage } from "@/store/requestErrors"
import {
  requestDetailHref,
  requestListHref,
  requestPickerHref,
} from "@/store/requestNavigation"
import { serverApi } from "@/store/serverApi"
import { type UUID } from "@/uuid"

import { AudiobookCover } from "./AudiobookCover"
import { EbookCover } from "./EbookCover"
import { HomeStripProgress } from "./HomeStripProgress"
import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
import { Menu } from "./ui/menu"
import { Text } from "./ui/text"

export function OpenRequestedBook({
  bookUuid,
  serverUuid,
  label = "Open book",
  onOpened,
  claimAutomaticOpen,
  compact,
}: {
  bookUuid: UUID
  serverUuid: UUID
  label?: string
  onOpened?: (() => void) | undefined
  claimAutomaticOpen?: (() => boolean) | undefined
  compact?: {
    showLabel?: boolean
    onError: (message: string | null) => void
  }
}) {
  const dispatch = useAppDispatch()
  const router = useRouter()
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The action names a format: open it, or download it and open when ready.
  const target = OPEN_TARGET[label]
  const [waitingFor, setWaitingFor] = useState<OpenTarget | null>(null)
  const { currentData: local } = useGetBookQuery(
    waitingFor ? { uuid: bookUuid } : skipToken,
  )
  const [downloadBook] = useDownloadBookMutation()
  // The tab stays mounted when another screen takes focus. Finish the
  // transfer, but never pull someone out of the book they opened instead.
  const generation = useRef(0)
  useFocusEffect(
    useCallback(
      () => () => {
        generation.current++
        setWaitingFor(null)
      },
      [],
    ),
  )

  function fail(message: string) {
    if (compact) compact.onError(message)
    else setError(message)
  }

  function openIn(book: BookWithRelations, wanted: OpenTarget) {
    const format = downloadedFormat(book, wanted.format)
    if (!format) return false
    router.push({
      pathname:
        wanted.format === "audiobook" ? "/listen/[uuid]" : "/read/[uuid]",
      params: { uuid: bookUuid, format },
    })
    onOpened?.()
    return true
  }

  const openWhenDownloaded = useEffectEvent((book: BookWithRelations) => {
    if (!waitingFor || book.serverUuid !== serverUuid) return
    if (openIn(book, waitingFor)) {
      setWaitingFor(null)
    } else if (book[waitingFor.format]?.downloadStatus === "ERROR") {
      setWaitingFor(null)
      fail("Could not download the book. Try again.")
    }
  })
  useEffect(() => {
    if (local) openWhenDownloaded(local)
  }, [local])

  async function openBook() {
    setOpening(true)
    setError(null)
    compact?.onError(null)
    const attempt = generation.current
    try {
      if (target) {
        const cached = await dispatch(
          localApi.endpoints.getBook.initiate(
            { uuid: bookUuid },
            { subscribe: false, forceRefetch: true },
          ),
        ).unwrap()
        if (generation.current !== attempt) return
        if (cached?.serverUuid === serverUuid && openIn(cached, target)) return
      }
      // Saves the book on this device, so it opens even when just delivered.
      await dispatch(
        serverApi.endpoints.getBook.initiate(
          { serverUuid, bookUuid },
          {
            forceRefetch: true,
            subscribe: false,
          },
        ),
      ).unwrap()
      const book = target
        ? await dispatch(
            localApi.endpoints.getBook.initiate(
              { uuid: bookUuid },
              { forceRefetch: true, subscribe: false },
            ),
          ).unwrap()
        : null
      if (generation.current !== attempt) return
      if (target && book && openIn(book, target)) return
      if (!target || !book?.[target.format]) {
        router.push({ pathname: "/book/[uuid]", params: { uuid: bookUuid } })
        onOpened?.()
        return
      }
      const status = book[target.format]?.downloadStatus
      if (status !== "QUEUED" && status !== "DOWNLOADING") {
        await downloadBook({ bookUuid, format: target.format }).unwrap()
      }
      if (generation.current === attempt) setWaitingFor(target)
    } catch {
      setWaitingFor(null)
      fail("Could not open the book. Try again.")
    } finally {
      setOpening(false)
    }
  }
  const busy = opening || waitingFor !== null
  const openAutomatically = useEffectEvent(() => {
    if (!busy && claimAutomaticOpen?.()) void openBook()
  })
  useEffect(() => {
    if (claimAutomaticOpen) openAutomatically()
  }, [claimAutomaticOpen])

  if (compact) {
    const shortLabel = compact.showLabel ? SHORT_LABEL[label] : undefined
    return (
      <Button
        size={shortLabel ? "default" : "icon"}
        className={shortLabel ? "min-h-11 gap-2 px-4" : "min-h-11 min-w-11"}
        accessibilityLabel={label}
        accessibilityState={{ busy }}
        disabled={busy}
        onPress={openBook}
      >
        <Icon
          as={label === "Listen now" ? Headphones : BookOpen}
          size={18}
          className="text-primary-foreground"
        />
        {shortLabel && (
          <Text className="text-primary-foreground">{shortLabel}</Text>
        )}
      </Button>
    )
  }

  return (
    <View className="items-start gap-2">
      <Button disabled={busy} onPress={openBook}>
        <Text className="font-semibold">
          {waitingFor
            ? "Downloading… opens when ready"
            : opening
              ? "Opening…"
              : label}
        </Text>
      </Button>
      {error && (
        <Text
          className="text-destructive text-sm"
          accessibilityLiveRegion="polite"
        >
          {error}
        </Text>
      )}
    </View>
  )
}

const SHORT_LABEL: Record<string, string> = {
  "Open read-along": "Read along",
  "Read ebook now": "Read",
  "Listen now": "Listen",
}

type OpenTarget = { format: "readaloud" | "ebook" | "audiobook" }

const OPEN_TARGET: Record<string, OpenTarget> = {
  "Open read-along": { format: "readaloud" },
  "Read ebook now": { format: "ebook" },
  "Listen now": { format: "audiobook" },
}

/** The downloaded format that serves `wanted`: a read-along holds both. */
function downloadedFormat(
  book: BookWithRelations,
  wanted: OpenTarget["format"],
): OpenTarget["format"] | null {
  if (book[wanted]?.downloadStatus === "DOWNLOADED") return wanted
  return book.readaloud?.downloadStatus === "DOWNLOADED" ? "readaloud" : null
}

export function RequestCover({ bookUuid }: { bookUuid: UUID }) {
  const { currentData: book } = useGetBookQuery({ uuid: bookUuid })
  return (
    <View className="bg-secondary size-full items-center justify-center overflow-hidden rounded">
      {(book?.ebookCoverUrl ?? book?.textCoverSha256) ? (
        <EbookCover book={book} />
      ) : (book?.audiobookCoverUrl ?? book?.audioCoverSha256) ? (
        <AudiobookCover book={book} />
      ) : (
        <Icon as={Download} size={18} className="text-muted-foreground" />
      )}
    </View>
  )
}

type RetryFeedback = { message: string; error?: true }

function useRequestSyncRetry(serverUuid: UUID, requestUuid: UUID) {
  const [retrySync, { isLoading: retrying }] =
    serverApi.useRetryRequestSyncMutation()
  const [feedback, setFeedback] = useState<RetryFeedback | null>(null)

  async function retry() {
    setFeedback(null)
    try {
      const { message } = await retrySync({ serverUuid, requestUuid }).unwrap()
      if (message) setFeedback({ message })
    } catch (cause) {
      setFeedback({ message: narrationRetryErrorMessage(cause), error: true })
    }
  }

  return { retry, retrying, feedback }
}

function NarrationRetryFeedback({
  feedback,
}: {
  feedback: RetryFeedback | null
}) {
  if (!feedback) return null
  return (
    <Text
      className={
        feedback.error
          ? "text-destructive text-sm"
          : "text-muted-foreground text-sm"
      }
      accessibilityLiveRegion="polite"
    >
      {feedback.message}
    </Text>
  )
}

export function RequestSyncRetryAction({
  serverUuid,
  requestUuid,
  canRetry,
}: {
  serverUuid: UUID
  requestUuid: UUID
  canRetry: boolean
}) {
  const { retry, retrying, feedback } = useRequestSyncRetry(
    serverUuid,
    requestUuid,
  )
  if (!canRetry && !feedback) return null
  return (
    <View className="items-start gap-2 px-4 pb-4">
      {canRetry && (
        <Button variant="outline" disabled={retrying} onPress={retry}>
          <Text>{RETRY_NARRATION_SYNC_LABEL}</Text>
        </Button>
      )}
      <NarrationRetryFeedback feedback={feedback} />
    </View>
  )
}

export function RequestSummary({
  request,
  serverUuid,
  home = false,
  onNavigate,
  claimAutomaticOpen,
}: {
  request: RequestView
  serverUuid: UUID
  home?: boolean
  onNavigate?: () => void
  claimAutomaticOpen?: (() => boolean) | undefined
}) {
  const router = useRouter()
  const card = getRequestCard(request)
  const { retry, retrying, feedback } = useRequestSyncRetry(
    serverUuid,
    request.uuid,
  )
  const [dismiss] = serverApi.useDismissRequestMutation()
  const [setHidden, { isLoading: hiding }] =
    serverApi.useSetActivityHiddenFromHomeMutation()
  const [error, setError] = useState<string | null>(null)
  const requestUuid = request.uuid
  const labelled = useWindowDimensions().width >= 600

  function retryCard() {
    setError(null)
    return retry()
  }

  async function toggleVisibility() {
    setError(null)
    try {
      await setHidden({
        serverUuid,
        requests: [requestUuid],
        syncs: [],
        hidden: !request.hiddenFromHome,
      }).unwrap()
    } catch (cause) {
      setError(requestErrorMessage(cause, "Could not update Home. Try again."))
    }
  }

  const errorMessage = error ? (
    <Text className="text-destructive text-sm" accessibilityLiveRegion="polite">
      {error}
    </Text>
  ) : (
    <NarrationRetryFeedback feedback={feedback} />
  )

  if (home) {
    return (
      <View className="border-border bg-card gap-1 rounded-xl border p-2">
        <View className="flex-row items-center gap-2">
          <View className="h-16 w-11 shrink-0">
            <RequestCover bookUuid={request.bookUuid} />
          </View>
          <View className="min-w-0 flex-1 gap-1">
            <Text className="font-semibold" numberOfLines={1}>
              {card.title}
            </Text>
            <Text className="text-muted-foreground text-xs">{card.status}</Text>
            {card.percent !== undefined && (
              <HomeStripProgress label={card.status} percent={card.percent} />
            )}
          </View>
          <View className="shrink-0 flex-row items-center gap-1">
            {card.primary && (
              <OpenRequestedBook
                serverUuid={serverUuid}
                bookUuid={request.bookUuid}
                label={card.primary}
                compact={{ onError: setError, showLabel: labelled }}
                onOpened={() => {
                  onNavigate?.()
                  if (card.dismissOnOpen)
                    void dismiss({ serverUuid, requestUuid })
                }}
              />
            )}
            <Menu
              actions={[
                ...card.pick.map((format) => ({
                  id: `pick-${format}`,
                  title: `${request[format].status === "choosing" ? "Pick" : "Pick another"} ${REQUEST_FORMAT_LABEL[format].toLowerCase()}`,
                  onPress: () => {
                    onNavigate?.()
                    router.push(
                      requestPickerHref(serverUuid, { requestUuid, format }),
                    )
                  },
                })),
                ...(card.retrySync
                  ? [
                      {
                        id: "retry",
                        title: RETRY_NARRATION_SYNC_LABEL,
                        attributes: { disabled: retrying },
                        onPress: retryCard,
                      },
                    ]
                  : []),
                {
                  id: "details",
                  title: "Request details",
                  onPress: () => {
                    onNavigate?.()
                    router.push(requestDetailHref(serverUuid, requestUuid))
                  },
                },
                {
                  id: "requests",
                  title: "All requests",
                  onPress: () => {
                    onNavigate?.()
                    router.push(requestListHref(serverUuid))
                  },
                },
                {
                  id: "visibility",
                  title: request.hiddenFromHome
                    ? "Show on Home"
                    : "Hide from Home",
                  attributes: { disabled: hiding },
                  onPress: toggleVisibility,
                },
              ]}
            >
              <Button
                variant="ghost"
                size="icon"
                className="min-h-11 min-w-11"
                accessibilityLabel={`Request options for ${request.work.title}`}
              >
                <Icon as={EllipsisVertical} size={22} />
              </Button>
            </Menu>
          </View>
        </View>
        {card.problem && (
          <Text className="text-muted-foreground text-xs">{card.problem}</Text>
        )}
        {errorMessage}
      </View>
    )
  }

  return (
    <View className="border-border bg-card gap-2 rounded-lg border p-4">
      <Text className="font-semibold">{card.title}</Text>
      {card.primary && (
        <OpenRequestedBook
          serverUuid={serverUuid}
          bookUuid={request.bookUuid}
          label={card.primary}
          claimAutomaticOpen={claimAutomaticOpen}
          onOpened={() => {
            if (card.dismissOnOpen) void dismiss({ serverUuid, requestUuid })
          }}
        />
      )}
      <Text className="text-muted-foreground text-sm">{card.status}</Text>
      {card.problem && <Text className="text-sm">{card.problem}</Text>}
      {(card.pick.length > 0 || card.retrySync) && (
        <View className="flex-row flex-wrap gap-2">
          {card.pick.map((format) => (
            <Link
              key={format}
              href={requestPickerHref(serverUuid, { requestUuid, format })}
              asChild
            >
              <Button variant="outline" size="flex">
                <Text numberOfLines={1}>
                  {request[format].status === "choosing"
                    ? "Pick"
                    : "Pick another"}{" "}
                  {REQUEST_FORMAT_LABEL[format].toLowerCase()}
                </Text>
              </Button>
            </Link>
          ))}
          {card.retrySync && (
            <Button variant="outline" disabled={retrying} onPress={retryCard}>
              <Text numberOfLines={1}>{RETRY_NARRATION_SYNC_LABEL}</Text>
            </Button>
          )}
        </View>
      )}
      {errorMessage}
    </View>
  )
}
