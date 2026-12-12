import { type PayloadAction, createSlice, nanoid } from "@reduxjs/toolkit"

import { logger } from "@/logger"
import { type StorytellerTrack } from "@/modules/readium/src/Readium.types"
import {
  type BookFormat,
  type BookRemoval,
  matchesBookFormat,
} from "@/store/bookOperations"
import { type UUID } from "@/uuid"

type BookOpen = BookFormat & {
  attempt: string
} & (
    | { phase: "opening" }
    | { phase: "ready"; readerUsername: string }
    | { phase: "failed"; error: string }
  )

type AttachedPlayback = {
  bookUuid: UUID
  format: "readaloud" | "audiobook"
  tracks: StorytellerTrack[]
  readerUsername: string
}

export type BookshelfState = {
  bookOpen: BookOpen | null
  currentlyPlayingBookUuid: UUID | null
  currentlyPlayingFormat: "readaloud" | "ebook" | "audiobook" | null
  playbackSpeedContext: "listening" | "reading"
  isAudioLoading: boolean
  tracks: StorytellerTrack[]
  position: number
  isPlaying: boolean
  currentTrack: StorytellerTrack | null
  currentTrackIndex: number
  currentSearchQuery: string | null
  footnoteContent: string | null
}

const initialState: BookshelfState = {
  bookOpen: null,
  currentlyPlayingBookUuid: null,
  currentlyPlayingFormat: null,
  playbackSpeedContext: "listening",
  isAudioLoading: false,
  tracks: [],
  position: 0,
  isPlaying: false,
  currentTrack: null,
  currentTrackIndex: 0,
  currentSearchQuery: null,
  footnoteContent: null,
}

function clearPlayer(state: BookshelfState) {
  state.currentlyPlayingBookUuid = null
  state.currentlyPlayingFormat = null
  state.playbackSpeedContext = "listening"
  state.isAudioLoading = false
  state.tracks = []
  state.position = 0
  state.isPlaying = false
  state.currentTrack = null
  state.currentTrackIndex = 0
}

export const bookshelfSlice = createSlice({
  name: "bookshelf",
  initialState,
  reducers: {
    bookOpened: {
      prepare(target: BookFormat & { resumePlayback?: boolean }) {
        return { payload: target, meta: { attempt: nanoid() } }
      },
      reducer(
        state,
        {
          payload,
          meta,
        }: PayloadAction<
          BookFormat & { resumePlayback?: boolean },
          string,
          { attempt: string }
        >,
      ) {
        if (
          state.bookOpen &&
          matchesBookFormat(payload, state.bookOpen) &&
          state.bookOpen.phase !== "failed"
        )
          return

        clearPlayer(state)
        state.bookOpen = {
          bookUuid: payload.bookUuid,
          format: payload.format,
          attempt: meta.attempt,
          phase: "opening",
        }
        state.currentlyPlayingBookUuid = payload.bookUuid
        state.currentlyPlayingFormat = payload.format
        state.isAudioLoading = true
      },
    },
    bookOpenSucceeded(
      state,
      action: PayloadAction<{
        attempt: string
        readerUsername: string
        tracks: StorytellerTrack[]
        trackIndex: number
        position: number
      }>,
    ) {
      if (
        state.bookOpen?.phase !== "opening" ||
        state.bookOpen.attempt !== action.payload.attempt
      )
        return
      const { tracks, trackIndex, position } = action.payload
      state.bookOpen = {
        ...state.bookOpen,
        phase: "ready",
        readerUsername: action.payload.readerUsername,
      }
      state.isAudioLoading = false
      state.tracks = tracks
      state.currentTrack = tracks[trackIndex] ?? null
      state.currentTrackIndex = trackIndex
      state.position = position
    },
    bookOpenFailed(
      state,
      action: PayloadAction<{ attempt: string; error: string }>,
    ) {
      if (
        state.bookOpen?.phase !== "opening" ||
        state.bookOpen.attempt !== action.payload.attempt
      )
        return
      state.bookOpen = {
        ...state.bookOpen,
        phase: "failed",
        error: action.payload.error,
      }
      clearPlayer(state)
    },
    playbackSpeedContextChanged(
      state,
      action: PayloadAction<{ context: "listening" | "reading" }>,
    ) {
      state.playbackSpeedContext = action.payload.context
    },
    // Seeds the currently-playing book + tracks when attaching to a session that
    // was started outside the app (e.g. Android Auto). Unlike bookOpened, this
    // has no listener side-effects: the native session is already playing, so we
    // only mirror its state into the store, never (re)load or seek the player.
    playerAttached: {
      prepare(payload: AttachedPlayback) {
        return { payload, meta: { attempt: nanoid() } }
      },
      reducer(
        state,
        action: PayloadAction<AttachedPlayback, string, { attempt: string }>,
      ) {
        const { bookUuid, format, tracks, readerUsername } = action.payload
        state.bookOpen = {
          bookUuid,
          format,
          attempt: action.meta.attempt,
          phase: "ready",
          readerUsername,
        }
        state.currentlyPlayingBookUuid = bookUuid
        state.currentlyPlayingFormat = format
        state.tracks = tracks
        state.isAudioLoading = false
        state.playbackSpeedContext = "listening"
      },
    },
    audioPositionChanged(state, action: PayloadAction<{ position: number }>) {
      if (state.bookOpen?.phase !== "ready") return
      state.position = action.payload.position
    },
    audioTrackChanged(
      state,
      action: PayloadAction<{
        track: StorytellerTrack
        position: number
        index: number
      }>,
    ) {
      if (
        state.bookOpen?.phase !== "ready" ||
        action.payload.track.bookUuid !== state.currentlyPlayingBookUuid ||
        !state.tracks.some((track) => track.uri === action.payload.track.uri)
      ) {
        logger.debug(
          `audioTrackChanged: ignoring track for ${action.payload.track.bookUuid} while ${state.currentlyPlayingBookUuid ?? "none"} is open`,
        )
        return
      }

      const trackFromState = state.tracks[action.payload.index]
      if (!trackFromState) {
        logger.debug(
          `audioTrackChanged: index ${action.payload.index} out of bounds (${state.tracks.length} tracks)`,
        )
      }
      state.currentTrack = trackFromState ?? action.payload.track
      state.position = action.payload.position
      state.currentTrackIndex = action.payload.index
    },
    isPlayingChanged(state, action: PayloadAction<{ isPlaying: boolean }>) {
      if (state.bookOpen?.phase !== "ready") return
      state.isPlaying = action.payload.isPlaying
    },
    bookDeleted(
      state,
      action: PayloadAction<BookRemoval & { error?: string }>,
    ) {
      if (!state.bookOpen || !matchesBookFormat(action.payload, state.bookOpen))
        return
      state.bookOpen = {
        ...state.bookOpen,
        phase: "failed",
        error:
          action.payload.error ?? "This format is no longer on your device.",
      }
      clearPlayer(state)
    },
    miniPlayerWidgetSwiped(state) {
      state.bookOpen = null
      clearPlayer(state)
    },
    searchQueryChanged(state, action: PayloadAction<{ query: string }>) {
      state.currentSearchQuery = action.payload.query
    },
    footnoteOpened(state, action: PayloadAction<{ content: string }>) {
      state.footnoteContent = action.payload.content
    },
    footnoteClosed(state) {
      state.footnoteContent = null
    },
  },
})
