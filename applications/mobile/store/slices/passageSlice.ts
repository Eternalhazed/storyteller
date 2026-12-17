import { type PayloadAction, createSlice, nanoid } from "@reduxjs/toolkit"

import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { type RemoteBookPosition, serverPositionUpdated } from "@/store/actions"
import { type UUID } from "@/uuid"

export type PassageContext = {
  bookUuid: UUID
  format: "ebook" | "readaloud" | "audiobook"
  surface: "text" | "audio"
}

type AudioPoint = { relativeUri: string; seconds: number }
export type Passage = { locator: ReadiumLocator; audio?: AudioPoint }
type Destination = { locator: ReadiumLocator } | { audio: AudioPoint }
type Purpose =
  | "reference"
  | "play-here"
  | "reveal-narration"
  | "resume-narration"
  | "chapter"
  | "return"
  | "continue"
  | "remote"
  | "keep"
  | "leave"
type Command =
  | "return"
  | "continue"
  | "remote"
  | "keep"
  | "leave"
  | "reveal-narration"
  | "resume-narration"
  | "retry"
type SearchPosition = { matches: ReadiumLocator[]; index: number }
type Jump = PassageContext & {
  purpose: "reference" | "chapter" | "play-here"
  origin: ReadiumLocator
  target: Destination
  excerpt?: string
  markMention?: boolean
  search?: SearchPosition
}
type Move = {
  id: string
  purpose: Purpose
  target: Destination
  state: "requested" | "display" | "failed"
  openedPreview: boolean
  excerpt?: string
  markMention?: boolean
  resolvedLocator?: ReadiumLocator
}

type Navigation = {
  context: PassageContext
  anchor: Passage
  viewport: Passage
  preview: boolean
  detached?: boolean
  livePreview?: boolean
  search?: SearchPosition
  move: Move | null
  remote?: RemoteBookPosition
}

type State = {
  navigation: Navigation | null
  narrationHold: PassageContext | null
}
const initialState: State = { navigation: null, narrationHold: null }

export function samePassageContext(a: PassageContext, b: PassageContext) {
  return (
    a.bookUuid === b.bookUuid &&
    a.format === b.format &&
    a.surface === b.surface
  )
}

function inContext(state: State, context: PassageContext) {
  const nav = state.navigation
  return nav && samePassageContext(nav.context, context) ? nav : null
}

export function isMoving(move: Move | null | undefined) {
  return !!move && move.state !== "failed"
}

/** The reader may show a different passage from the one saved as progress. */
export function getReaderViewportLocator(
  navigation: Navigation | null,
  context: PassageContext,
): ReadiumLocator | undefined {
  if (
    navigation &&
    samePassageContext(navigation.context, context) &&
    (navigation.detached || navigation.preview || isMoving(navigation.move))
  ) {
    return navigation.viewport.locator
  }
  return undefined
}

export function getBookSearchAnchors(
  navigation: Navigation | null,
  saved: ReadiumLocator | null,
) {
  return {
    boundary: navigation?.preview ? navigation.anchor.locator : saved,
    chapter:
      navigation?.preview || navigation?.detached
        ? navigation.viewport.locator
        : saved,
  }
}

function isNarratedReader(context: PassageContext) {
  return context.format === "readaloud" && context.surface === "text"
}

function detachNarration(
  state: State,
  context: PassageContext,
  locator: ReadiumLocator,
) {
  if (!isNarratedReader(context) || isMoving(state.navigation?.move)) return
  const nav = inContext(state, context)
  if (nav?.preview || nav?.detached) return
  const viewport = { locator }
  state.navigation = {
    context,
    anchor: viewport,
    viewport,
    preview: false,
    detached: true,
    move: null,
    ...(nav?.remote && { remote: nav.remote }),
  }
}
/** A text detour never owns the audio position. */
export function holdsPlayerPosition(nav: Navigation) {
  const moving = isMoving(nav.move)
  if (isNarratedReader(nav.context)) {
    const purpose = nav.move?.purpose
    if (
      purpose === "reveal-narration" ||
      purpose === "resume-narration" ||
      (nav.preview && (purpose === "reference" || purpose === "return")) ||
      (!moving && (nav.detached || nav.preview))
    )
      return false
  }
  return nav.preview || moving
}

export const passageSlice = createSlice({
  name: "passage",
  initialState,
  reducers: {
    jump: {
      prepare: (payload: Jump) => ({ payload: { ...payload, id: nanoid() } }),
      reducer(state, { payload }: PayloadAction<Jump & { id: string }>) {
        const previous = inContext(state, payload)
        if (isMoving(state.navigation?.move)) return
        const playHere = payload.purpose === "play-here"
        const preview =
          payload.purpose === "reference" || (playHere && !!previous?.preview)
        const origin = { locator: payload.origin }
        const nav: Navigation =
          previous && (previous.preview || previous.detached)
            ? previous
            : {
                context: {
                  bookUuid: payload.bookUuid,
                  format: payload.format,
                  surface: payload.surface,
                },
                anchor: origin,
                viewport: origin,
                preview,
                ...(previous?.remote && { remote: previous.remote }),
                move: null,
              }
        if (!previous?.preview && (preview || payload.purpose === "chapter"))
          nav.anchor = origin
        nav.preview = preview
        if (payload.search) nav.search = payload.search
        else delete nav.search
        if (payload.purpose === "chapter") {
          delete nav.detached
          delete nav.livePreview
        } else if (preview) delete nav.detached
        nav.move = {
          id: payload.id,
          purpose: payload.purpose,
          target: payload.target,
          state: "requested",
          openedPreview: preview && !previous?.preview && !playHere,
          ...(payload.excerpt && { excerpt: payload.excerpt }),
          ...(payload.markMention && { markMention: true }),
        }
        state.navigation = nav
      },
    },
    command: {
      prepare: (context: PassageContext, command: Command) => ({
        payload: { context, command, id: nanoid() },
      }),
      reducer(
        state,
        {
          payload,
        }: PayloadAction<{
          context: PassageContext
          command: Command
          id: string
        }>,
      ) {
        const held =
          state.narrationHold &&
          samePassageContext(state.narrationHold, payload.context)
        if (held && payload.command === "leave") state.narrationHold = null
        const nav = inContext(state, payload.context)
        if (!nav) return
        const { command, id } = payload
        if (command === "leave") {
          if (nav.move?.purpose === "leave") return
          if (
            !nav.preview ||
            nav.context.surface === "text" ||
            !nav.anchor.audio
          ) {
            if (nav.remote) {
              if (nav.preview) nav.viewport = nav.anchor
              nav.preview = false
              delete nav.livePreview
              delete nav.search
              delete nav.detached
              nav.move = null
            } else {
              state.navigation = null
            }
            return
          }
          // Prevent pending position/seek events from committing the preview.
          nav.move = {
            id,
            purpose: "leave",
            target: nav.anchor,
            state: "requested",
            openedPreview: false,
          }
          return
        }
        if (
          held &&
          (command === "resume-narration" ||
            command === "reveal-narration" ||
            command === "return")
        )
          return
        if (isMoving(nav.move)) return
        if (command === "retry") {
          if (nav.move?.state === "failed")
            nav.move = { ...nav.move, id, state: "requested" }
          return
        }
        if (
          (command === "reveal-narration" || command === "resume-narration") &&
          (!isNarratedReader(nav.context) || (!nav.detached && !nav.preview))
        )
          return
        if (command === "continue" && (!nav.preview || nav.move)) return
        if (
          (command === "remote" || command === "keep") &&
          (nav.preview || !nav.remote)
        )
          return
        nav.move = {
          id,
          purpose: command,
          target:
            command === "return"
              ? nav.anchor
              : command === "remote" && nav.remote
                ? { locator: nav.remote.locator }
                : nav.viewport,
          state: "requested",
          openedPreview: false,
        }
      },
    },
    livePreviewStarted(state, { payload }: PayloadAction<{ id: string }>) {
      const nav = state.navigation
      if (nav?.move?.id === payload.id && nav.preview) nav.livePreview = true
    },
    originCaptured(
      state,
      { payload }: PayloadAction<{ id: string; origin: Passage }>,
    ) {
      const nav = state.navigation
      if (nav?.move?.id !== payload.id) return
      nav.anchor = payload.origin
    },
    displayLocatorResolved(
      state,
      { payload }: PayloadAction<{ id: string; locator: ReadiumLocator }>,
    ) {
      const nav = state.navigation
      if (nav?.move?.id === payload.id && nav.move.state === "display")
        nav.move.resolvedLocator = payload.locator
    },
    narrationDetached(
      state,
      {
        payload,
      }: PayloadAction<{ context: PassageContext; locator: ReadiumLocator }>,
    ) {
      detachNarration(state, payload.context, payload.locator)
    },
    narrationProtectionStarted(
      state,
      { payload }: PayloadAction<PassageContext>,
    ) {
      if (isNarratedReader(payload)) state.narrationHold = payload
    },
    narrationViewportMeasured(
      state,
      {
        payload,
      }: PayloadAction<{
        context: PassageContext
        locator: ReadiumLocator
        released: boolean
        sentenceVisible?: boolean
      }>,
    ) {
      const { context, locator, released, sentenceVisible } = payload
      const held =
        state.narrationHold && samePassageContext(state.narrationHold, context)
      if (released) {
        if (!held) return
        state.narrationHold = null
      } else if (held) {
        return
      }
      const nav = inContext(state, context)
      if (sentenceVisible && nav?.detached && !nav.move) {
        state.navigation = null
      } else if (released && sentenceVisible === false) {
        detachNarration(state, context, locator)
      }
    },
    displayRequested(
      state,
      { payload }: PayloadAction<{ id: string; locator: ReadiumLocator }>,
    ) {
      const nav = state.navigation
      if (nav?.move?.id !== payload.id) return
      nav.move.state = "display"
      nav.move.target = { locator: payload.locator }
    },
    viewportChanged(
      state,
      {
        payload,
      }: PayloadAction<{ context: PassageContext; locator: ReadiumLocator }>,
    ) {
      const nav = inContext(state, payload.context)
      if (!nav?.preview && !nav?.detached) return
      // Play here checks the visible page; it never moves the reader. Do not
      // lose a scroll during lookup and then reject every tap in the new chapter.
      if (nav.move?.purpose === "play-here") {
        if (
          "locator" in nav.move.target &&
          nav.move.target.locator.href.split("#", 1)[0] !==
            payload.locator.href.split("#", 1)[0]
        )
          nav.move = null
      } else if (isMoving(nav.move)) return
      nav.viewport = { locator: payload.locator }
    },
    moveFailed(state, { payload }: PayloadAction<{ id: string }>) {
      const nav = state.navigation
      if (nav?.move?.id !== payload.id) return
      nav.move.state = "failed"
    },
    moveCompleted(
      state,
      { payload }: PayloadAction<{ id: string; viewport: Passage }>,
    ) {
      const nav = state.navigation
      if (nav?.move?.id !== payload.id) return
      const { purpose } = nav.move
      nav.viewport = payload.viewport
      nav.move = null
      if (purpose === "reference" || purpose === "chapter") return
      if (
        (purpose === "return" ||
          purpose === "leave" ||
          purpose === "reveal-narration" ||
          purpose === "resume-narration") &&
        nav.remote
      ) {
        nav.preview = false
        delete nav.livePreview
        delete nav.search
        delete nav.detached
        nav.anchor = payload.viewport
        return
      }
      state.navigation = null
    },
    reset(state) {
      state.navigation = null
      state.narrationHold = null
    },
  },
  extraReducers: (builder) => {
    builder.addCase(serverPositionUpdated, (state, { payload }) => {
      const nav = state.navigation
      if (
        nav?.context.bookUuid !== payload.bookUuid ||
        (!nav.preview && !nav.detached && !nav.remote && !isMoving(nav.move))
      )
        return
      if (!nav.remote || payload.timestamp >= nav.remote.timestamp)
        nav.remote = payload
    })
  },
})
