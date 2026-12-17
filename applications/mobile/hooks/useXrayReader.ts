import { type RefObject, useEffect, useLayoutEffect, useState } from "react"
import { Platform } from "react-native"
import { useStore } from "react-redux"

import {
  type EPUBViewRef,
  type ReadiumLocator,
} from "@/modules/readium/src/Readium.types"
import { type RootState } from "@/store/appState"
import { isMoving, samePassageContext } from "@/store/slices/passageSlice"
import { measureXrayPage, registerXrayReader } from "@/store/xrayReader"
import { type UUID } from "@/uuid"

export function useXrayReader(
  bookUuid: UUID,
  format: "readaloud" | "ebook",
  ref: RefObject<EPUBViewRef | null>,
) {
  useLayoutEffect(
    () => registerXrayReader({ bookUuid, format, ref }),
    [bookUuid, format, ref],
  )
}

/** One location per focused sheet or selection, independent of later player ticks. */
export function useXrayLocation(
  bookUuid: UUID | undefined,
  format: "readaloud" | "ebook" | "audiobook" | undefined,
  surface: "text" | "audio",
  saved: ReadiumLocator | null | undefined,
  enabled: boolean,
) {
  const store = useStore<RootState>()
  function capture() {
    const nav = store.getState().passage.navigation
    const navigation =
      nav &&
      bookUuid &&
      format &&
      samePassageContext(nav.context, { bookUuid, format, surface })
        ? nav
        : null
    return {
      bookUuid,
      format,
      measure: surface === "text" && Platform.OS === "android",
      moving: isMoving(navigation?.move),
      previewAnchor: navigation?.preview
        ? navigation.anchor.locator
        : undefined,
      locator:
        navigation?.preview || navigation?.detached
          ? navigation.viewport.locator
          : saved,
    }
  }
  const [origin, setOrigin] = useState(capture)
  const [measured, setMeasured] = useState<ReadiumLocator | null>()
  useEffect(() => {
    if (!enabled || !origin.measure || origin.moving) return
    let cancelled = false
    // The saved locator may be a spoken sentence many pages from the screen.
    void measureXrayPage(origin.bookUuid, origin.format).then((page) => {
      if (!cancelled) setMeasured(page)
    })
    return () => {
      cancelled = true
    }
  }, [enabled, origin])
  const locator =
    origin.moving || origin.bookUuid !== bookUuid || origin.format !== format
      ? null
      : origin.measure
        ? measured
        : (origin.locator ?? null)
  function refresh() {
    setMeasured(undefined)
    setOrigin(capture())
  }
  return { locator, previewAnchor: origin.previewAnchor, refresh }
}
