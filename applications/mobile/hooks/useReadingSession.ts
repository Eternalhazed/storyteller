import { skipToken } from "@reduxjs/toolkit/query"
import { useFocusEffect } from "expo-router"
import { useCallback } from "react"

import { logger } from "@/logger"
import { type ReadingSession } from "@/store/continueReading"
import { useGetBookQuery, useListServersQuery } from "@/store/localApi"
import {
  readingProfileKey,
  rememberBookSession,
} from "@/store/readingPersonalization"

import { updateReadingProfile } from "./useReadingPersonalization"

/** Record only a visible, ready reader or player, not a details-screen visit. */
export function useRememberReadingSession(session: ReadingSession | null) {
  const uuid = session?.bookUuid
  const mode = session?.mode
  const format = session?.format
  const { currentData: book } = useGetBookQuery(uuid ? { uuid } : skipToken)
  const { currentData: servers } = useListServersQuery()
  const profile =
    book && servers ? readingProfileKey(servers, book.serverUuid) : null

  useFocusEffect(
    useCallback(() => {
      if (!uuid || !mode || !format || !profile) return
      const session: ReadingSession | null =
        mode === "reading" && format !== "audiobook"
          ? { bookUuid: uuid, mode, format }
          : mode === "listening" && format !== "ebook"
            ? { bookUuid: uuid, mode, format }
            : null
      if (!session) return
      const openedAt = Date.now()
      void updateReadingProfile(profile, (previous) =>
        rememberBookSession(previous, session, openedAt),
      ).catch(() => {
        logger.error("Could not remember the last reading session")
      })
    }, [uuid, mode, format, profile]),
  )
}
