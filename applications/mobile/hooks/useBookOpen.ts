import { useFocusEffect } from "expo-router"
import { useCallback, useRef } from "react"

import { useAppDispatch, useAppSelector } from "@/store/appState"
import { type DownloadFormat } from "@/store/downloadLifecycle"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { type UUID } from "@/uuid"

export function useBookOpen(bookUuid: UUID, format: DownloadFormat) {
  const dispatch = useAppDispatch()
  const requested = useRef<string | null>(null)
  const key = `${bookUuid}:${format}`
  const open = useAppSelector(({ bookshelf }) => {
    const open = bookshelf.bookOpen
    return open?.bookUuid === bookUuid && open.format === format ? open : null
  })
  const retry = useCallback(() => {
    requested.current = key
    dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format }))
  }, [bookUuid, dispatch, format, key])
  useFocusEffect(retry)

  if (open?.phase === "failed")
    return { phase: open.phase, error: open.error, retry }
  if (!open && requested.current === key) {
    return {
      phase: "failed" as const,
      error: "This book is no longer open.",
      retry,
    }
  }
  return { phase: open?.phase ?? "opening", error: undefined, retry }
}
