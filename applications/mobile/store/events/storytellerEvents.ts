import { AppState, Platform } from "react-native"

import { logger } from "@/logger"
import { Storyteller } from "@/modules/readium"
import {
  type PlaybackClip,
  type PlaybackClipSource,
} from "@/modules/readium/src/Readium.types"
import { playerClipChanged } from "@/store/actions"
import { type AppStore } from "@/store/appState"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"

function listenWhenActive(...args: Parameters<typeof Storyteller.addListener>) {
  AppState.addEventListener("change", (appState) => {
    if (appState === "active") {
      Storyteller.addListener(...args)
    } else {
      Storyteller.removeListener(...args)
    }
  })

  if (AppState.currentState === "active") {
    Storyteller.addListener(...args)
  }
}

export function addStorytellerEventListeners(store: AppStore) {
  let lastPositionDispatch = 0
  listenWhenActive("positionChanged", ({ position }) => {
    const now = Date.now()
    if (now - lastPositionDispatch < 500) return

    lastPositionDispatch = now
    store.dispatch(bookshelfSlice.actions.audioPositionChanged({ position }))
  })

  listenWhenActive("trackChanged", ({ track, position, index }) => {
    store.dispatch(
      bookshelfSlice.actions.audioTrackChanged({ track, position, index }),
    )
  })

  Storyteller.addListener("isPlayingChanged", ({ isPlaying }) => {
    store.dispatch(bookshelfSlice.actions.isPlayingChanged({ isPlaying }))
  })

  function getReadaloudSession() {
    const open = store.getState().bookshelf.bookOpen
    return open?.phase === "ready" && open.format === "readaloud" ? open : null
  }

  function dispatchClip(clip: PlaybackClip, source: PlaybackClipSource) {
    const session = getReadaloudSession()
    if (
      !session ||
      source.bookUuid !== session.bookUuid ||
      source.format !== session.format ||
      source.attempt !== session.attempt
    )
      return

    store.dispatch(
      playerClipChanged({
        clip,
        source,
        readerUsername: session.readerUsername,
      }),
    )
  }

  async function catchUpClip(session = getReadaloudSession()) {
    if (!session) return
    if (Platform.OS === "ios") {
      // iOS still sends untagged events. Never attribute an old event's
      // locator to the new book; query the current native clip instead.
      const track = await Storyteller.getCurrentTrack()
      if (
        track?.bookUuid !== session.bookUuid ||
        getReadaloudSession() !== session
      )
        return
    }

    const clip = await Storyteller.getCurrentClip()
    if (!clip || getReadaloudSession() !== session) return
    if (clip.source) {
      dispatchClip(clip, clip.source)
    } else if (Platform.OS === "ios") {
      dispatchClip(clip, {
        bookUuid: session.bookUuid,
        format: "readaloud",
        attempt: session.attempt,
      })
    }
  }

  listenWhenActive("clipChanged", (clip) => {
    if (clip.source) {
      dispatchClip(clip, clip.source)
    } else if (Platform.OS === "ios") {
      void catchUpClip().catch((error: unknown) => logger.warn(error))
    }
  })

  AppState.addEventListener("change", (appState) => {
    if (appState === "active") {
      const session = getReadaloudSession()
      Storyteller.getIsPlaying().then((isPlaying) => {
        store.dispatch(bookshelfSlice.actions.isPlayingChanged({ isPlaying }))

        // If the audio is currently playing, then do a one-time catch up so that
        // we can display the correct highlight in the reader.
        //
        // If not, then we will have caught up when the player paused/stopped
        if (isPlaying && session && getReadaloudSession() === session) {
          void catchUpClip(session).catch((error: unknown) =>
            logger.warn(error),
          )
        }
      })

      Promise.all([
        Storyteller.getPosition(),
        Storyteller.getCurrentTrack(),
        Storyteller.getCurrentTrackIndex(),
      ]).then(([position, track, index]) => {
        if (!track) return
        store.dispatch(
          bookshelfSlice.actions.audioTrackChanged({ track, position, index }),
        )
      })
    }
  })
}
