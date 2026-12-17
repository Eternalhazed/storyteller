import { router } from "expo-router"
import { ChevronsUpDown, FastForward, Rewind } from "lucide-react-native"
import { useMemo, useState } from "react"
import { Alert, Pressable, TouchableOpacity, View } from "react-native"

import type { BookWithRelations } from "@/database/books"
import { cn } from "@/lib/utils"
import { getHrefChapterTitle } from "@/links"
import {
  nextFragmentPressed,
  playerTrackChanged,
  previousFragmentPressed,
} from "@/store/actions"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import {
  buildTimeline,
  playbackWindow,
  seekTarget,
} from "@/store/audioTimeline"
import {
  useGetBookPositionsQuery,
  useGetBookPreferencesQuery,
  useUpdateBookPreferenceMutation,
} from "@/store/localApi"
import { positionIndexAtProgression } from "@/store/locatorFormat"
import {
  formatTime,
  getCurrentTrackIndex,
  getPlaybackRate,
  getPosition,
  getTracks,
} from "@/store/selectors/bookshelfSelectors"
import { holdsPlayerPosition, passageSlice } from "@/store/slices/passageSlice"

import { EbookCover } from "./EbookCover"
import {
  bookProgressFraction,
  formatBookPercent,
  formatPages,
} from "./miniPlayerProgress"
import { PlayPause } from "./PlayPause"
import { ProgressBar } from "./ProgressBar"
import { SleepTimerItem } from "./toolbarItems/SleepTimerItem"
import { SpeedItem } from "./toolbarItems/SpeedItem"
import { HideableView } from "./ui/HideableView"
import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
import { Menu } from "./ui/menu"
import { Text } from "./ui/text"

type Props = {
  book: BookWithRelations
  format: "ebook" | "readaloud"
  hidden: boolean
  floatingToolbar: boolean
}

const choices = [
  { mode: "text", scope: "chapter", title: "Chapter pages" },
  { mode: "text", scope: "book", title: "Book pages" },
  { mode: "pages-left", scope: "chapter", title: "Chapter pages left" },
  { mode: "pages-left", scope: "book", title: "Book pages left" },
  { mode: "audio", scope: "chapter", title: "Chapter time left" },
  { mode: "audio", scope: "book", title: "Book time left" },
] as const

export function MiniPlayer({ book, format, hidden, floatingToolbar }: Props) {
  const locator = book.position?.locator
  const { currentData: bookPrefs } = useGetBookPreferencesQuery({
    uuid: book.uuid,
  })
  const [update] = useUpdateBookPreferenceMutation()
  const position = useAppSelector(getPosition)
  const trackIndex = useAppSelector(getCurrentTrackIndex)
  const tracks = useAppSelector(getTracks)
  const rate = useAppSelector(getPlaybackRate)
  const blocked = useAppSelector(
    ({ passage }) =>
      !!passage.navigation &&
      passage.navigation.context.bookUuid === book.uuid &&
      holdsPlayerPosition(passage.navigation),
  )
  const dispatch = useAppDispatch()
  const manifest =
    format === "readaloud" ? book.readaloud?.epubManifest : book.ebook?.manifest
  const toc = book.readaloud?.audioManifest?.toc
  const timeline = useMemo(() => buildTimeline(tracks, toc), [tracks, toc])
  const chapter = playbackWindow(timeline, trackIndex, position)
  const { currentData: positions } = useGetBookPositionsQuery({
    bookUuid: book.uuid,
    format,
  })
  const pages = useMemo(
    () => positions?.filter((page) => page.href === locator?.href) ?? [],
    [positions, locator?.href],
  )
  const chapterName = useMemo(
    () =>
      locator?.href && manifest?.toc
        ? getHrefChapterTitle(locator.href, manifest.toc)
        : undefined,
    [manifest, locator?.href],
  )
  const [preview, setPreview] = useState<number | null>(null)
  const scope = bookPrefs?.detailView?.scope ?? "chapter"
  const mode = bookPrefs?.detailView?.mode ?? "text"
  const display = format === "ebook" && mode === "audio" ? "text" : mode
  const audio = display === "audio"
  const whole = scope === "book"
  const chapterFraction = bookProgressFraction(locator?.locations?.progression)
  const chapterTarget = whole || audio ? null : (preview ?? chapterFraction)
  const chapterPage = useMemo(
    () =>
      chapterTarget === null
        ? 0
        : positionIndexAtProgression(pages, chapterTarget, "progression") + 1,
    [pages, chapterTarget],
  )
  if (!bookPrefs) return null
  const fraction = bookProgressFraction(
    audio && timeline.duration
      ? chapter.absolute / timeline.duration
      : locator?.locations?.totalProgression,
  )
  // Page estimates are discrete. Use the exact chapter fraction for the bar,
  // even in a short chapter with just one or two addressable positions.
  const stop = audio && !whole ? chapter.duration : 1
  const progress = whole ? fraction : audio ? chapter.elapsed : chapterFraction
  const canSeek = !blocked && !whole && (audio ? stop > 0 : pages.length > 1)
  const label = audio && !whole ? timeline.unit : whole ? "Book" : "Chapter"
  const title = audio
    ? chapter.title
    : chapterName || locator?.title || book.title
  const pageCount = whole ? (positions?.length ?? 0) : pages.length
  const pageIndex = whole
    ? (locator?.locations?.position ?? Math.ceil(pageCount * fraction))
    : chapterPage
  const remaining = whole
    ? timeline.duration - chapter.absolute
    : chapter.duration - (preview ?? chapter.elapsed)
  const amount = audio
    ? `${formatTime(Math.max(0, remaining), rate)} left`
    : formatPages(pageIndex, pageCount, display === "pages-left")
  const description = [
    amount && `${label} ${amount}`,
    formatBookPercent(fraction, scope),
  ]
    .filter(Boolean)
    .join(" · ")
  function seek(value: number) {
    if (blocked || whole) return
    if (audio) {
      const target = seekTarget(timeline, chapter.start + value)
      if (target) dispatch(playerTrackChanged(target))
    } else {
      const next =
        pages[positionIndexAtProgression(pages, value, "progression")]
      if (next && locator)
        dispatch(
          passageSlice.actions.jump({
            bookUuid: book.uuid,
            format,
            surface: "text",
            purpose: "chapter",
            origin: locator,
            target: { locator: next },
          }),
        )
    }
  }
  return (
    <View>
      <HideableView
        hidden={hidden}
        className={cn(
          "ios:pb-[max(calc(env(safe-area-inset-bottom)_-_--spacing(4)),--spacing(2))] android:pb-2 z-3 px-safe-or-3",
          floatingToolbar
            ? "bg-background border-t-foreground ios:bottom-0 android:bottom-safe absolute right-0 left-0 border-t"
            : "android:mb-safe-or-2",
        )}
      >
        <View className="flex-row items-center gap-0">
          <ProgressBar
            className="min-w-0 flex-1"
            accessibilityLabel={`${label} progress`}
            step={audio ? 1 : 0}
            stop={stop}
            progress={preview ?? progress}
            onProgressChange={canSeek ? seek : undefined}
            onPreviewChange={setPreview}
          />
          {format === "readaloud" && (
            <>
              <Button
                accessibilityLabel="Previous section"
                disabled={blocked}
                variant="ghost"
                size="icon"
                className="size-12"
                onPress={() => dispatch(previousFragmentPressed())}
              >
                <Icon as={Rewind} size={20} />
              </Button>
              <View className="w-12 items-center">
                <PlayPause automaticRewind={false} tonal />
              </View>
              <Button
                accessibilityLabel="Next section"
                disabled={blocked}
                variant="ghost"
                size="icon"
                className="size-12"
                onPress={() => dispatch(nextFragmentPressed())}
              >
                <Icon as={FastForward} size={20} />
              </Button>
            </>
          )}
        </View>
        <View className="flex-row items-center gap-2">
          <TouchableOpacity
            accessibilityLabel={`Open details for ${book.title}`}
            accessibilityRole="button"
            className="size-11 justify-center"
            onPress={() =>
              router.push({
                pathname: "/book/[uuid]",
                params: { uuid: book.uuid },
              })
            }
          >
            <View className="h-10 w-7 self-center overflow-hidden rounded-sm">
              <EbookCover book={book} />
            </View>
          </TouchableOpacity>
          <View className="min-w-0 flex-1">
            <Menu
              actions={choices
                .filter(
                  (choice) => format === "readaloud" || choice.mode !== "audio",
                )
                .map(({ title, mode, scope: target }) => ({
                  title,
                  state: target === scope && mode === display ? "on" : "off",
                  onPress: () =>
                    void update({
                      bookUuid: book.uuid,
                      name: "detailView",
                      value: { mode, scope: target },
                    })
                      .unwrap()
                      .catch(() =>
                        Alert.alert(
                          "Couldn’t change progress display",
                          "Try again.",
                        ),
                      ),
                }))}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Change progress display. ${title}. ${description}`}
                className="min-h-12 justify-center active:opacity-60"
              >
                <Text numberOfLines={1} className="text-sm font-semibold">
                  {title}
                </Text>
                <View className="flex-row items-center gap-1">
                  <Text className="text-muted-foreground shrink text-xs">
                    {description}
                  </Text>
                  <Icon
                    as={ChevronsUpDown}
                    size={14}
                    className="text-muted-foreground"
                  />
                </View>
              </Pressable>
            </Menu>
          </View>
          {format === "readaloud" && (
            <View className="flex-row items-center">
              <SpeedItem />
              <SleepTimerItem />
            </View>
          )}
        </View>
      </HideableView>
    </View>
  )
}
