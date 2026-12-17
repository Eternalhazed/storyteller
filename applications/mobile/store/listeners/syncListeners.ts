import { isAnyOf } from "@reduxjs/toolkit"
import { Alert } from "react-native"

import { logger } from "@/logger"
import { seekAndConfirm } from "@/store/confirmedSeek"
import { recordRecentPosition } from "@/store/recentPositions"

import {
  Storyteller,
  buildAudiobookLocator,
  getClip,
  getFragment,
} from "@/modules/readium"
import {
  type ReadiumLocator,
  type StorytellerTrack,
} from "@/modules/readium/src/Readium.types"
import {
  bookLocatorChanged,
  playerClipChanged,
  playerTrackChanged,
  serverPositionUpdated,
} from "@/store/actions"
import { localApi } from "@/store/localApi"
import {
  getCurrentlyPlayingBookUuid,
  getCurrentlyPlayingFormat,
  getIsPlaying,
} from "@/store/selectors/bookshelfSelectors"
import {
  holdsPlayerPosition,
  isMoving,
  passageSlice,
} from "@/store/slices/passageSlice"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { type UUID } from "@/uuid"

import { startAppListening } from "./listenerMiddleware"

const { actions: passage } = passageSlice

const matchReaderLocatorUpdate = isAnyOf(
  bookLocatorChanged,
  serverPositionUpdated,
)

startAppListening({
  matcher: matchReaderLocatorUpdate,
  effect: async (action, listenerApi) => {
    const { bookUuid, locator, timestamp } = action.payload
    const { passage: initialPassage, bookshelf } = listenerApi.getState()
    const nav = initialPassage.navigation
    if (nav?.context.bookUuid === bookUuid) {
      if (action.type === serverPositionUpdated.type && nav.remote) return
      if (nav.detached || isMoving(nav.move) || nav.preview) {
        if (action.type === bookLocatorChanged.type) {
          listenerApi.dispatch(
            passage.viewportChanged({ context: nav.context, locator }),
          )
        }
        return
      }
    }
    if (
      bookLocatorChanged.match(action) &&
      getIsPlaying(listenerApi.getState())
    )
      return

    const updatePositionPromise = listenerApi.dispatch(
      localApi.endpoints.updatePosition.initiate(
        {
          bookUuid,
          locator,
          timestamp,
          ...("username" in action.payload &&
          typeof action.payload.username === "string"
            ? { username: action.payload.username }
            : {}),
        },
        { track: false },
      ),
    )

    await updatePositionPromise.unwrap()

    const book = await listenerApi
      .dispatch(
        localApi.endpoints.getBook.initiate(
          { uuid: bookUuid },
          { subscribe: false },
        ),
      )
      .unwrap()

    if (!book) return

    const currentlyPlaying = getCurrentlyPlayingBookUuid(listenerApi.getState())
    if (bookUuid !== currentlyPlaying) return

    const format = getCurrentlyPlayingFormat(listenerApi.getState())
    if (!format) return

    let positions: ReadiumLocator[] | null = null
    if (format !== "audiobook") {
      positions = await listenerApi
        .dispatch(
          localApi.endpoints.getBookPositions.initiate(
            { bookUuid, format },
            { forceRefetch: false, subscribe: false },
          ),
        )
        .unwrap()
    }

    const clip = await getClip(book, format, locator, positions)

    if (!clip) return
    const latest = listenerApi.getState()
    // A play-here move can start and finish while an old page is resolving.
    if (
      getCurrentlyPlayingBookUuid(latest) !== bookUuid ||
      latest.bookshelf.bookOpen !== bookshelf.bookOpen ||
      latest.passage !== initialPassage ||
      (bookLocatorChanged.match(action) && getIsPlaying(latest))
    )
      return

    await Storyteller.seekTo(clip.relativeUrl, clip.start, true)
  },
})

startAppListening({
  actionCreator: playerTrackChanged,
  effect: async (action, listenerApi) => {
    const state = listenerApi.getState()
    const bookUuid = getCurrentlyPlayingBookUuid(state)
    const format = getCurrentlyPlayingFormat(state)
    const nav = state.passage.navigation
    if (
      !bookUuid ||
      !format ||
      (nav?.context.bookUuid === bookUuid && holdsPlayerPosition(nav))
    )
      return
    const session = state.bookshelf.bookOpen
    const selectBook = localApi.endpoints.getBook.select({ uuid: bookUuid })
    const owner = selectBook(state).data
    if (
      session?.phase !== "ready" ||
      !owner ||
      owner.readerUsername !== session.readerUsername
    )
      return
    const { relativeUri, position = 0 } = action.payload
    const track = state.bookshelf.tracks.find(
      (track) => track.relativeUri === relativeUri,
    )
    if (!track || track.bookUuid !== bookUuid) return
    const current = () => {
      const latest = listenerApi.getState()
      const nav = latest.passage.navigation
      return (
        !listenerApi.signal.aborted &&
        latest.bookshelf.bookOpen === session &&
        latest.passage === state.passage &&
        selectBook(latest).data?.readerUsername === session.readerUsername &&
        !(nav?.context.bookUuid === bookUuid && holdsPlayerPosition(nav))
      )
    }
    const timestamp = Date.now()
    listenerApi.cancelActiveListeners()
    let locator
    try {
      await seekAndConfirm({
        bookUuid,
        relativeUri,
        seconds: position,
        current,
        delay: listenerApi.delay,
      })
      if (!current()) return
      locator = await getLocatorFromTrackPosition(
        bookUuid,
        format,
        track,
        position,
      )
    } catch (error) {
      if (current()) {
        logger.warn("Could not confirm playback position", error)
        Alert.alert(
          "Couldn’t confirm the new position",
          "Check the player and try again.",
        )
      }
      return
    }
    if (!locator || !current()) return
    await listenerApi
      .dispatch(
        localApi.endpoints.updatePosition.initiate(
          {
            bookUuid,
            locator,
            timestamp,
            username: owner.readerUsername,
          },
          { track: false },
        ),
      )
      .unwrap()
    await recordRecentPosition(
      { bookUuid, format },
      locator,
      "seek",
      timestamp,
      owner,
    ).catch(() => logger.warn("Could not save recent listening position"))
  },
})

export async function getLocatorFromTrackPosition(
  bookUuid: UUID,
  format: "ebook" | "readaloud" | "audiobook",
  track: StorytellerTrack,
  position: number,
): Promise<ReadiumLocator | undefined> {
  if (format !== "audiobook") {
    const fragment = await getFragment(bookUuid, track.relativeUri, position)
    return fragment?.locator
  }

  const tracks = await Storyteller.getTracks()
  return buildAudiobookLocator(tracks, track, position)
}

startAppListening({
  actionCreator: bookshelfSlice.actions.isPlayingChanged,
  effect: async (action, listenerApi) => {
    const original = listenerApi.getOriginalState()
    const nav = listenerApi.getState().passage.navigation
    const playingBook = getCurrentlyPlayingBookUuid(original)
    if (nav?.context.bookUuid === playingBook && holdsPlayerPosition(nav)) {
      if (
        action.payload.isPlaying &&
        nav.preview &&
        (nav.move?.purpose !== "play-here" || !isMoving(nav.move))
      )
        await Storyteller.pause()
      return
    }
    if (action.payload.isPlaying) return
    if (
      getIsPlaying(listenerApi.getOriginalState()) ===
      getIsPlaying(listenerApi.getState())
    )
      return

    listenerApi.unsubscribe()
    try {
      const currentTrack = await Storyteller.getCurrentTrack()
      if (!currentTrack) return

      const position = await Storyteller.getPosition()

      const currentBookUuid = getCurrentlyPlayingBookUuid(
        listenerApi.getState(),
      )
      if (!currentBookUuid || currentBookUuid !== playingBook) return

      const format = getCurrentlyPlayingFormat(listenerApi.getState())
      if (!format) return

      const locator = await getLocatorFromTrackPosition(
        currentBookUuid,
        format,
        currentTrack,
        position,
      )

      if (!locator) return
      const latest = listenerApi.getState()
      if (
        latest.bookshelf.bookOpen !== original.bookshelf.bookOpen ||
        latest.passage !== original.passage ||
        getIsPlaying(latest) ||
        currentTrack.bookUuid !== currentBookUuid
      )
        return

      const payload = {
        bookUuid: currentBookUuid,
        locator: locator,
        timestamp: Date.now(),
      }

      await listenerApi
        .dispatch(
          localApi.endpoints.updatePosition.initiate(payload, { track: false }),
        )
        .unwrap()
    } finally {
      listenerApi.subscribe()
    }
  },
})

startAppListening({
  actionCreator: playerClipChanged,
  effect: async ({ payload }, listenerApi) => {
    const { clip, source, readerUsername } = payload
    const { bookshelf, passage } = listenerApi.getState()
    const session = bookshelf.bookOpen
    if (
      session?.phase !== "ready" ||
      session.format !== "readaloud" ||
      source.format !== session.format ||
      source.bookUuid !== session.bookUuid ||
      source.attempt !== session.attempt ||
      readerUsername !== session.readerUsername
    )
      return
    const nav = passage.navigation
    if (nav?.context.bookUuid === session.bookUuid && holdsPlayerPosition(nav))
      return

    listenerApi.unsubscribe()
    try {
      await listenerApi
        .dispatch(
          localApi.endpoints.updatePosition.initiate(
            {
              bookUuid: source.bookUuid,
              locator: clip.locator,
              timestamp: Date.now(),
              username: readerUsername,
            },
            { track: false },
          ),
        )
        .unwrap()
    } finally {
      listenerApi.subscribe()
    }
  },
})
