import { isAnyOf } from "@reduxjs/toolkit"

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
  bookDoubleTapped,
  bookLocatorChanged,
  miniPlayerSliderChapterPositionChanged,
  nextTrackPressed,
  playerClipChanged,
  playerPositionSeeked,
  playerTotalPositionSeeked,
  playerTrackChanged,
  prevTrackPressed,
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
  bookDoubleTapped,
  miniPlayerSliderChapterPositionChanged,
  bookLocatorChanged,
  serverPositionUpdated,
)

startAppListening({
  matcher: matchReaderLocatorUpdate,
  effect: async (action, listenerApi) => {
    const { bookUuid, locator, timestamp } = action.payload
    const nav = listenerApi.getState().passage.navigation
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
    if (getCurrentlyPlayingBookUuid(latest) !== bookUuid) return
    const currentNav = latest.passage.navigation
    if (
      currentNav?.context.bookUuid === bookUuid &&
      (currentNav.detached || isMoving(currentNav.move) || currentNav.preview)
    )
      return

    if (action.type === bookDoubleTapped.type) {
      await Storyteller.seekTo(clip.relativeUrl, clip.start + 0.01, true)
      await Storyteller.play(false)
    } else {
      await Storyteller.seekTo(clip.relativeUrl, clip.start, true)
    }
  },
})

const matchPlayerPositionUpdate = isAnyOf(
  playerTotalPositionSeeked,
  playerPositionSeeked,
  playerTrackChanged,
  nextTrackPressed,
  prevTrackPressed,
)

startAppListening({
  matcher: matchPlayerPositionUpdate,
  effect: async (action, listenerApi) => {
    listenerApi.unsubscribe()

    try {
      switch (action.type) {
        // case playerTotalPositionSeeked.type: {
        // const { progress } = action.payload

        // let skipTo = progress
        // let nextTrack = null

        // const tracks = await TrackPlayer.getQueue()

        // let acc = 0
        // for (let i = 0; i < tracks.length; i++) {
        //   const track = tracks[i]!
        //   acc += track.duration ?? 0
        //   if (acc > progress) break
        //   nextTrack = i
        //   skipTo -= track.duration ?? 0
        // }
        // if (nextTrack === null) return

        // await TrackPlayer.skip(nextTrack, skipTo)
        // break
        // }
        case playerPositionSeeked.type: {
          const { progress } = action.payload

          await Storyteller.skip(progress)
          break
        }
        case playerTrackChanged.type: {
          const { relativeUri, position } = action.payload
          await Storyteller.seekTo(relativeUri, position ?? 0)
          break
        }
        case nextTrackPressed.type: {
          await Storyteller.next()
          break
        }
        case prevTrackPressed.type: {
          await Storyteller.prev()
          break
        }
      }
    } finally {
      listenerApi.subscribe()
    }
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
        nav.move?.purpose !== "play-here"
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
      const latest = listenerApi.getState().passage.navigation
      if (
        latest?.context.bookUuid === currentBookUuid &&
        holdsPlayerPosition(latest)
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
  effect: async (action, listenerApi) => {
    listenerApi.unsubscribe()
    try {
      const { clip } = action.payload
      const currentBookUuid = getCurrentlyPlayingBookUuid(
        listenerApi.getState(),
      )
      if (!currentBookUuid) return
      const nav = listenerApi.getState().passage.navigation
      if (nav?.context.bookUuid === currentBookUuid && holdsPlayerPosition(nav))
        return

      const locator = clip.locator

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
