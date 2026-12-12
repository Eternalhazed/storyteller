import { useFocusEffect, useNavigation, useRouter } from "expo-router"
import {
  BookOpen,
  Download,
  Headphones,
  type LucideIcon,
  Pause,
  RotateCcw,
} from "lucide-react-native"
import { useCallback, useRef, useState } from "react"
import {
  Alert,
  AppState,
  Pressable,
  View,
  useWindowDimensions,
} from "react-native"
import { useStore } from "react-redux"

import { type BookWithRelations } from "@/database/books"
import { Storyteller } from "@/modules/readium"
import { type AppStore, useAppSelector } from "@/store/appState"
import {
  type ReadingSession,
  continueDownloadOutcome,
} from "@/store/continueReading"
import {
  localApi,
  useDownloadBookMutation,
  useGetBookQuery,
} from "@/store/localApi"
import { readingProfileKey } from "@/store/readingPersonalization"
import {
  formatTimeHuman,
  getBookDuration,
  getHumanFormattedRemainingTime,
  getPercentComplete,
} from "@/store/selectors/bookshelfSelectors"

import { AudiobookCover } from "./AudiobookCover"
import { EbookCover } from "./EbookCover"
import { HomeStripProgress } from "./HomeStripProgress"
import { getBookDownloadState } from "./bookDownloadState"
import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
import { Text } from "./ui/text"

const useAppStore = useStore.withTypes<AppStore>()

type Props = {
  book: BookWithRelations
  session: ReadingSession
  /** e.g. "Sharpe #21 · 3 ahead" */
  seriesLabel?: string | null
}

// Some ebooks ship without a cover image; show the audiobook art instead of an
// empty frame.
function hasTextCover(book: BookWithRelations) {
  return Boolean(book.ebookCoverUrl ?? book.textCoverSha256)
}

function hasAudioCover(book: BookWithRelations) {
  return Boolean(book.audiobookCoverUrl ?? book.audioCoverSha256)
}

export function ContinueReading({ book, session, seriesLabel }: Props) {
  const router = useRouter()
  const navigation = useNavigation()
  const store = useAppStore()
  const { currentData, refetch } = useGetBookQuery({ uuid: book.uuid })
  const current = currentData ?? book
  const locator = current.position?.locator
  const listening = session.mode === "listening"
  const matchingPlayer = useAppSelector(
    ({ bookshelf }) =>
      bookshelf.currentlyPlayingBookUuid === book.uuid &&
      bookshelf.currentlyPlayingFormat === session.format,
  )
  const playing = useAppSelector(
    ({ bookshelf }) => matchingPlayer && bookshelf.isPlaying,
  )
  const trackTitle = useAppSelector(({ bookshelf }) =>
    matchingPlayer && bookshelf.currentTrack?.bookUuid === book.uuid
      ? bookshelf.currentTrack.title
      : null,
  )
  const audioProgress = useAppSelector((state) =>
    listening && matchingPlayer && trackTitle && getBookDuration(state) > 0
      ? getPercentComplete(state)
      : null,
  )
  const liveRemainingTime = useAppSelector((state) =>
    (listening || playing) &&
    matchingPlayer &&
    trackTitle &&
    getBookDuration(state) > 0
      ? getHumanFormattedRemainingTime(state)
      : null,
  )
  const progress =
    audioProgress === null
      ? locator?.locations?.totalProgression
      : audioProgress / 100
  const chapter = (
    listening ? (trackTitle ?? locator?.title) : locator?.title
  )?.trim()
  const hasProgress = progress !== undefined && progress >= 0 && progress <= 1
  const progressLabel = hasProgress
    ? `${Math.round(progress * 100)}% ${listening ? "listened" : "read"}`
    : null
  const manifest =
    session.format === "audiobook"
      ? current.audiobook?.manifest
      : session.format === "readaloud"
        ? current.readaloud?.audioManifest
        : null
  const duration = manifest?.metadata.duration
  const remainingTime =
    liveRemainingTime ??
    (listening &&
    hasProgress &&
    duration &&
    Number.isFinite(duration) &&
    duration > 0
      ? formatTimeHuman(duration * (1 - progress))
      : null)
  const details = [
    playing ? "Playing" : null,
    chapter && chapter !== book.title ? chapter : null,
    progressLabel,
    remainingTime ? `${remainingTime} left` : null,
  ]
    .filter(Boolean)
    .join(" · ")
  const author = book.authors[0]?.name
  const { width, fontScale } = useWindowDimensions()
  const labelled = width / Math.max(fontScale, 1) >= 560
  const hasCover = hasTextCover(book) || hasAudioCover(book)

  const [downloadBook] = useDownloadBookMutation()
  const activity = useAppSelector((state) => state.transferFeedback.download)
  const isAvailable = current[session.format]?.downloadStatus === "DOWNLOADED"
  const downloadState = isAvailable
    ? null
    : getBookDownloadState(current, session.format, activity)
  const [openWhenReady, setOpenWhenReady] = useState(false)
  const intent = useRef<(() => void) | null>(null)
  useFocusEffect(
    useCallback(() => {
      setOpenWhenReady(false)
      return () => intent.current?.()
    }, []),
  )

  function openDetails() {
    router.push({ pathname: "/book/[uuid]", params: { uuid: book.uuid } })
  }

  function open() {
    router.push({
      pathname: listening ? "/listen/[uuid]" : "/read/[uuid]",
      params: { uuid: book.uuid, format: session.format },
    })
  }

  function downloadAndOpen() {
    if (
      intent.current ||
      !navigation.isFocused() ||
      AppState.currentState !== "active"
    )
      return
    const target = { bookUuid: book.uuid, format: session.format }
    const bookSelector = localApi.endpoints.getBook.select({ uuid: book.uuid })
    const serversSelector = localApi.endpoints.listServers.select()
    const getProfile = () => {
      const { data: servers } = serversSelector(store.getState())
      return servers && readingProfileKey(servers, book.serverUuid)
    }
    const profile = getProfile()
    if (!profile) return
    let observed = false
    const unsubscribe = store.subscribe(() => check(false))
    const appSubscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") finish(false)
    })
    function stop() {
      unsubscribe()
      appSubscription.remove()
      intent.current = null
    }
    function finish(shouldOpen: boolean) {
      if (intent.current !== stop) return
      stop()
      setOpenWhenReady(false)
      if (
        shouldOpen &&
        navigation.isFocused() &&
        AppState.currentState === "active"
      )
        open()
    }
    function check(enqueueChecked: boolean) {
      if (intent.current !== stop) return
      if (
        getProfile() !== profile ||
        !navigation.isFocused() ||
        AppState.currentState !== "active"
      ) {
        finish(false)
        return
      }
      const state = store.getState()
      const book = bookSelector(state).data
      const outcome = continueDownloadOutcome({
        target,
        activity: state.transferFeedback.download,
        status: book?.[target.format]?.downloadStatus,
        observed,
      })
      if (outcome === "pending") observed = true
      if (outcome === "open") finish(true)
      else if (outcome === "clear" || (enqueueChecked && outcome === "waiting"))
        finish(false)
    }
    intent.current = stop
    setOpenWhenReady(true)
    void downloadBook(target)
      .unwrap()
      .then(async () => {
        if (intent.current !== stop || observed) return
        // The mutation enqueues; it does not mean that a file was downloaded.
        // Refresh once to disarm an enqueue that was declined or already cancelled.
        await refetch().unwrap()
        check(true)
      })
      .catch(() => finish(false))
  }

  const downloading =
    downloadState &&
    ["queued", "downloading", "preparing"].includes(downloadState.status)
  const canDownload =
    downloadState?.action === "download" ||
    downloadState?.action === "retry" ||
    downloadState?.canResume
  const showReadingProgress =
    !downloadState || downloadState.status === "download"
  const stripProgress =
    showReadingProgress && hasProgress
      ? progress * 100
      : (downloadState?.progress ?? null)
  const status =
    downloadState && (!showReadingProgress || !details)
      ? `${downloadState.label}${downloading && openWhenReady ? " — opens when ready" : ""}`
      : details

  return (
    <View className="border-border bg-card mr-3 flex-row items-center gap-3 rounded-xl border p-2">
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`Details for ${book.title}`}
        onPress={openDetails}
        className="bg-secondary h-16 w-11 shrink-0 items-center justify-center overflow-hidden rounded"
      >
        {!hasCover && (
          <Icon
            as={listening ? Headphones : BookOpen}
            size={18}
            className="text-muted-foreground"
          />
        )}
        {hasCover &&
          (listening || (!hasTextCover(book) && hasAudioCover(book)) ? (
            <AudiobookCover book={book} />
          ) : (
            <EbookCover book={book} />
          ))}
      </Pressable>
      <View className="min-w-0 flex-1 gap-1">
        <Text
          className="text-muted-foreground text-xs"
          accessibilityRole="header"
        >
          Continue
        </Text>
        <Pressable accessibilityRole="link" onPress={openDetails}>
          <Text className="font-semibold" numberOfLines={1}>
            {book.title}
          </Text>
          {!!(author || seriesLabel) && (
            <Text className="text-muted-foreground text-xs" numberOfLines={1}>
              {[author, seriesLabel].filter(Boolean).join(" · ")}
            </Text>
          )}
        </Pressable>
        {stripProgress !== null && (
          <HomeStripProgress
            percent={stripProgress}
            label={
              showReadingProgress && progressLabel
                ? progressLabel
                : "Download progress"
            }
          />
        )}
        {!!status && (
          <Text className="text-muted-foreground text-xs" numberOfLines={3}>
            {status}
          </Text>
        )}
      </View>
      <View className="shrink-0 flex-row items-center gap-2">
        {downloadState ? (
          canDownload && (
            <StripButton
              icon={downloadState.action === "retry" ? RotateCcw : Download}
              label={
                downloadState.action === "retry"
                  ? "Retry"
                  : downloadState.canResume
                    ? "Resume download"
                    : "Download"
              }
              accessibilityLabel={
                downloadState.action === "retry"
                  ? `Retry download and continue ${book.title}`
                  : downloadState.canResume
                    ? `Resume downloading and continue ${book.title}`
                    : `Download and continue ${book.title}`
              }
              labelled={labelled}
              primary
              onPress={downloadAndOpen}
            />
          )
        ) : (
          <>
            {playing && (
              <StripButton
                icon={Pause}
                label="Pause"
                accessibilityLabel={`Pause ${book.title}`}
                labelled={labelled}
                onPress={() => {
                  void Storyteller.pause().catch(() =>
                    Alert.alert("Could not pause playback"),
                  )
                }}
              />
            )}
            <StripButton
              icon={listening ? Headphones : BookOpen}
              label={
                playing
                  ? listening
                    ? "Open player"
                    : "Open reader"
                  : listening
                    ? "Listen"
                    : "Read"
              }
              accessibilityLabel={`${listening ? "Open player for" : "Open reader for"} ${book.title}`}
              labelled={labelled}
              primary
              onPress={open}
            />
          </>
        )}
      </View>
    </View>
  )
}

function StripButton({
  icon,
  label,
  accessibilityLabel,
  labelled,
  primary = false,
  onPress,
}: {
  icon: LucideIcon
  label: string
  accessibilityLabel: string
  labelled: boolean
  primary?: boolean
  onPress: () => void
}) {
  const tint = primary ? "text-primary-foreground" : "text-foreground"
  return (
    <Button
      size={labelled ? "default" : "icon"}
      variant={primary ? "default" : "secondary"}
      className={labelled ? "min-h-11 gap-2 px-4" : "min-h-11 min-w-11"}
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
    >
      <Icon as={icon} size={18} className={tint} />
      {labelled && <Text className={tint}>{label}</Text>}
    </Button>
  )
}
