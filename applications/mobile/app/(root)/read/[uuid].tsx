import { NavigationBar } from "expo-navigation-bar"
import { useLocalSearchParams, useSegments } from "expo-router"
import { StatusBar } from "expo-status-bar"
import { useEffect } from "react"
import { Platform } from "react-native"

import { BookOpenRecovery } from "@/components/BookOpenRecovery"
import { Epub } from "@/components/Epub"
import { FinishPrompt } from "@/components/FinishPrompt"
import { LoadingView } from "@/components/LoadingView"
import { useBookOpen } from "@/hooks/useBookOpen"
import { useIsFocused } from "@/hooks/useIsFocused"
import { useIsNotBackground } from "@/hooks/useIsNotBackground"
import {
  useClosePassageOnUnmount,
  usePassageNavigation,
} from "@/hooks/usePassageSurface"
import { useRememberReadingSession } from "@/hooks/useReadingSession"
import { useSpansFold } from "@/lib/pose"
import { useAppDispatch } from "@/store/appState"
import { useGetBookQuery } from "@/store/localApi"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { isMoving } from "@/store/slices/passageSlice"
import { type UUID } from "@/uuid"

export default function BookScreen() {
  const { uuid, format } = useLocalSearchParams() as {
    uuid: UUID
    format: "readaloud" | "ebook"
  }

  const dispatch = useAppDispatch()
  const open = useBookOpen(uuid, format)
  const passageContext = { bookUuid: uuid, format, surface: "text" } as const
  useClosePassageOnUnmount(passageContext)
  const movingToPassage = isMoving(usePassageNavigation(passageContext)?.move)

  const { data: book } = useGetBookQuery({ uuid })
  const locator = book?.position?.locator

  const isFocused = useIsFocused()
  const segments = useSegments()
  const isReaderSheetOpen =
    segments.includes("navigation-menu") ||
    segments.includes("speed-menu") ||
    segments.includes("reading-settings") ||
    segments.includes("footnote")
  const isNotBackground = useIsNotBackground()

  const showEpub =
    open.phase === "ready" &&
    !!book &&
    !!locator &&
    // Closing the native sheet can change segments before focus comes back.
    // Keep the reader mounted until the pending jump has settled.
    (isFocused || isReaderSheetOpen || movingToPassage) &&
    // Keep Android's viewport and selection state while a lookup app is open.
    (isNotBackground || (Platform.OS === "android" && format === "readaloud"))

  useRememberReadingSession(
    showEpub && book[format]?.downloadStatus === "DOWNLOADED"
      ? { bookUuid: uuid, mode: "reading", format }
      : null,
  )

  useEffect(() => {
    dispatch(
      bookshelfSlice.actions.playbackSpeedContextChanged({
        context: format === "readaloud" && showEpub ? "reading" : "listening",
      }),
    )

    return () => {
      dispatch(
        bookshelfSlice.actions.playbackSpeedContextChanged({
          context: "listening",
        }),
      )
    }
  }, [dispatch, format, showEpub])

  // Immersive reading on Android: the page and the player run to the bottom
  // edge, and a swipe up from the edge shows the system buttons for a moment.
  // Leaving the reader, or the app going to the background, brings them back.
  useEffect(() => {
    if (Platform.OS !== "android" || !showEpub || !isNotBackground) return
    NavigationBar.setHidden(true)
    return () => {
      NavigationBar.setHidden(false)
    }
  }, [showEpub, isNotBackground])

  const spansFold = useSpansFold()

  return (
    <>
      <StatusBar
        verticalBarBehaviorIOS={spansFold ? "disabled" : "automatic"}
      />
      {open.phase === "failed" ? (
        <BookOpenRecovery
          bookUuid={uuid}
          format={format}
          error={open.error}
          retry={open.retry}
        />
      ) : !showEpub || !book || !locator ? (
        <LoadingView />
      ) : (
        <Epub key={book.uuid} format={format} book={book} locator={locator} />
      )}
      {showEpub && isFocused && <FinishPrompt bookUuid={uuid} />}
    </>
  )
}
