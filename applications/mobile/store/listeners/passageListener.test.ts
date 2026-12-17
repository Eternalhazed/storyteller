import { setImmediate } from "node:timers/promises"

import { configureStore } from "@reduxjs/toolkit"
import { Alert } from "react-native"
import { afterEach, expect, test, vi } from "vitest"

import {
  type PlaybackClip,
  type PlaybackClipSource,
  type ReadiumLocator,
  type StorytellerTrack,
} from "@/modules/readium/src/Readium.types"
import {
  bookDoubleTapped,
  bookLocatorChanged,
  playerClipChanged,
  playerTrackChanged,
  readerArrivalReported,
  serverPositionUpdated,
} from "@/store/actions"
import { type AppStore } from "@/store/appState"
import { addStorytellerEventListeners } from "@/store/events/storytellerEvents"
import { recordRecentPosition } from "@/store/recentPositions"
import {
  type BookshelfState,
  bookshelfSlice,
} from "@/store/slices/bookshelfSlice"
import { type PassageContext, passageSlice } from "@/store/slices/passageSlice"
import { type UUID } from "@/uuid"

import "./passageListener"
import { listenerMiddleware } from "./listenerMiddleware"

const db = vi.hoisted(() => ({
  getBook: vi.fn(),
  updatePosition: vi.fn(),
}))
const playback = vi.hoisted(() => ({
  addListener:
    vi.fn<(event: string, listener: (clip: PlaybackClip) => void) => void>(),
  getCurrentTrack: vi.fn(),
  getIsPlaying: vi.fn(),
  recoverNarrationQueue: vi.fn(),
  setRate: vi.fn(),
  getPosition: vi.fn(),
  pause: vi.fn(),
  play: vi.fn(),
  seekTo: vi.fn(),
  getClip: vi.fn(),
  getFragment: vi.fn(),
}))

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Platform: { OS: "android" },
  AppState: { currentState: "active", addEventListener: vi.fn() },
}))
vi.mock("@sentry/react-native", () => ({ captureException: vi.fn() }))
vi.mock("@/logger", () => ({ logger: { debug: vi.fn(), warn: vi.fn() } }))
vi.mock("@/store/recentPositions", () => ({
  recordRecentPosition: vi.fn(async () => {}),
}))
vi.mock("@/modules/readium", () => ({
  Storyteller: playback,
  getClip: playback.getClip,
  getFragment: playback.getFragment,
}))
vi.mock("@/store/localApi", () => ({
  localApi: {
    endpoints: {
      deleteBook: { matchFulfilled: () => false },
      getBook: {
        initiate: () => () => ({ unwrap: db.getBook }),
        select: () => () => ({ data: { readerUsername: "reader" } }),
      },
      getBookPreferences: {
        select: () => () => ({ data: { audio: { speed: 1.5 } } }),
      },
      getBookPositions: { initiate: () => () => ({ unwrap: async () => [] }) },
      updatePosition: {
        initiate: (position: unknown) => () => ({
          unwrap: () => db.updatePosition(position),
        }),
      },
    },
  },
}))

const bookUuid = "105956c0-9874-4769-b969-a53609151fa3" as UUID
const context: PassageContext = { bookUuid, format: "ebook", surface: "text" }
const { actions } = passageSlice
const chapter = (number: number): ReadiumLocator => ({
  href: `chapter${number}.xhtml`,
  type: "application/xhtml+xml",
})

const reader: PassageContext = { ...context, format: "readaloud" }
const anotherBook = "30414408-4fc3-44d8-b9f9-d56873d76543" as UUID
const readerUsername = "reader"

function sentence(chapterNumber: number, number = 17) {
  return {
    ...chapter(chapterNumber),
    locations: { fragments: [`chapter${chapterNumber}-s${number}`] },
  }
}

function openBook(
  format: PassageContext["format"] = "ebook",
  tracks: StorytellerTrack[] = [],
) {
  playback.getIsPlaying.mockResolvedValue(true)
  db.getBook.mockResolvedValue({
    readerUsername,
    position: { locator: chapter(19), timestamp: 1 },
    [format]: { downloadStatus: "DOWNLOADED" },
  })
  db.updatePosition.mockResolvedValue(null)
  const store = configureStore({
    reducer: {
      bookshelf: bookshelfSlice.reducer,
      passage: passageSlice.reducer,
    },
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware().prepend(listenerMiddleware.middleware),
  })
  const request = store.dispatch(
    bookshelfSlice.actions.bookOpened({ bookUuid, format }),
  )
  store.dispatch(
    bookshelfSlice.actions.bookOpenSucceeded({
      attempt: request.meta.attempt,
      readerUsername,
      tracks,
      trackIndex: 0,
      position: 0,
    }),
  )
  return store
}

function currentClipSource(store: {
  getState: () => { bookshelf: BookshelfState }
}): PlaybackClipSource {
  const open = store.getState().bookshelf.bookOpen!
  return { bookUuid: open.bookUuid, format: "readaloud", attempt: open.attempt }
}

async function openTapViewport(
  chapterNumber: number,
  { preview = false, isPlaying = false } = {},
) {
  const relativeUri = "audio.m4b"
  const store = openBook("readaloud", [
    {
      bookUuid,
      relativeUri,
      uri: "file:///audio.m4b",
      bookTitle: "Book",
      title: "Audio",
      duration: 900,
      mimeType: "audio/mp4",
      narrator: null,
      author: null,
      coverUri: null,
    },
  ])
  const origin = chapter(chapterNumber)
  if (preview) {
    const reference = actions.jump({
      ...reader,
      purpose: "reference",
      origin: chapter(19),
      target: { locator: origin },
    })
    store.dispatch(reference)
    await vi.waitFor(() =>
      expect(store.getState().passage.navigation?.move?.state).toBe("display"),
    )
    store.dispatch(
      readerArrivalReported({ id: reference.payload.id, arrived: true }),
    )
    await vi.waitFor(() =>
      expect(store.getState().passage.navigation?.move).toBeNull(),
    )
  } else {
    store.dispatch(
      actions.narrationDetached({ context: reader, locator: origin }),
    )
  }
  if (isPlaying)
    store.dispatch(bookshelfSlice.actions.isPlayingChanged({ isPlaying }))

  const target = sentence(chapterNumber)
  const start = chapterNumber * 10 + 1.25
  let seconds = 190
  playback.getClip.mockImplementation(async (_book, _format, locator) =>
    locator.locations?.fragments?.[0] === target.locations?.fragments?.[0]
      ? { relativeUrl: relativeUri, start }
      : null,
  )
  playback.getCurrentTrack.mockResolvedValue({ bookUuid, relativeUri })
  playback.getPosition.mockImplementation(async () => seconds)
  const applySeek = async (_track: string, position: number) => {
    seconds = position
  }
  playback.seekTo.mockImplementation(applySeek)

  const navigation = () => store.getState().passage.navigation
  const tap = (locator: ReadiumLocator = target, uuid = bookUuid) =>
    store.dispatch(bookDoubleTapped({ bookUuid: uuid, locator, origin }))
  const reportArrival = async (arrived: boolean) => {
    await vi.waitFor(() => expect(navigation()?.move?.state).toBe("display"))
    store.dispatch(
      readerArrivalReported({ id: navigation()!.move!.id, arrived }),
    )
  }
  return {
    store,
    navigation,
    tap,
    reportArrival,
    origin,
    target,
    relativeUri,
    start,
    applySeek,
    getSeconds: () => seconds,
  }
}

afterEach(() => vi.resetAllMocks())

test("no saved progress changes on a reference, a preview page turn, a remote update, or Return", async () => {
  const store = openBook()
  const jump = actions.jump({
    ...context,
    purpose: "reference",
    origin: chapter(19),
    target: { locator: chapter(8) },
  })
  store.dispatch(jump)
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move?.state).toBe("display"),
  )
  store.dispatch(readerArrivalReported({ id: jump.payload.id, arrived: true }))
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move).toBeNull(),
  )

  store.dispatch(
    bookLocatorChanged({ bookUuid, locator: chapter(9), timestamp: 2 }),
  )
  store.dispatch(
    serverPositionUpdated({ bookUuid, locator: chapter(22), timestamp: 3 }),
  )
  expect(store.getState().passage.navigation?.viewport.locator).toEqual(
    chapter(9),
  )
  expect(db.updatePosition).not.toHaveBeenCalled()

  const back = actions.command(context, "return")
  store.dispatch(back)
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move).toMatchObject({
      state: "display",
      target: { locator: chapter(19) },
    }),
  )
  store.dispatch(readerArrivalReported({ id: back.payload.id, arrived: true }))
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.preview).toBe(false),
  )
  expect(db.updatePosition).not.toHaveBeenCalled()
  expect(recordRecentPosition).not.toHaveBeenCalled()
  expect(store.getState().passage.navigation?.remote?.locator).toEqual(
    chapter(22),
  )
})

test("a failed chapter target writes nothing; retry saves only after the reader confirms", async () => {
  const store = openBook()
  const jump = actions.jump({
    ...context,
    purpose: "chapter",
    origin: chapter(19),
    target: { locator: chapter(25) },
  })
  store.dispatch(jump)
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move?.state).toBe("display"),
  )
  store.dispatch(readerArrivalReported({ id: jump.payload.id, arrived: false }))
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move?.state).toBe("failed"),
  )
  expect(db.updatePosition).not.toHaveBeenCalled()

  const retry = actions.command(context, "retry")
  store.dispatch(retry)
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move?.state).toBe("display"),
  )
  expect(db.updatePosition).not.toHaveBeenCalled()
  store.dispatch(readerArrivalReported({ id: retry.payload.id, arrived: true }))
  await vi.waitFor(() =>
    expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ bookUuid, locator: chapter(25) }),
    ),
  )
  expect(store.getState().passage.navigation?.anchor.locator).toEqual(
    chapter(19),
  )
  expect(recordRecentPosition).toHaveBeenCalledExactlyOnceWith(
    context,
    chapter(25),
    "jump",
    undefined,
    expect.objectContaining({ position: expect.anything() }),
  )
})

test.each([true, false])(
  "a manual seek only saves a position the player reached (arrived: %s)",
  async (arrived) => {
    const track: StorytellerTrack = {
      bookUuid,
      bookTitle: "Book",
      title: "Chapter 3",
      relativeUri: "03.mp3",
      uri: "file:///03.mp3",
      duration: 120,
      mimeType: "audio/mpeg",
      narrator: null,
      author: null,
      coverUri: null,
    }
    const store = openBook("readaloud", [track])
    playback.getCurrentTrack.mockResolvedValue(track)
    playback.getPosition.mockResolvedValue(arrived ? 48 : 50)
    playback.getFragment.mockResolvedValue({ locator: sentence(3) })
    playback.seekTo.mockResolvedValue(undefined)
    store.dispatch(
      playerTrackChanged({ relativeUri: track.relativeUri, position: 48 }),
    )
    if (arrived) {
      await vi.waitFor(() =>
        expect(recordRecentPosition).toHaveBeenCalledWith(
          { bookUuid, format: "readaloud" },
          sentence(3),
          "seek",
          expect.any(Number),
          expect.objectContaining({ readerUsername: "reader" }),
        ),
      )
      expect(db.updatePosition).toHaveBeenCalledWith(
        expect.objectContaining({ bookUuid, locator: sentence(3) }),
      )
    } else {
      await vi.waitFor(() => expect(Alert.alert).toHaveBeenCalled(), {
        timeout: 2000,
      })
      expect(db.updatePosition).not.toHaveBeenCalled()
      expect(recordRecentPosition).not.toHaveBeenCalled()
    }
  },
)

test.each([true, false])(
  "a playing page jump requires a visible sentence and its audio (mapped: %s)",
  async (mapped) => {
    const store = openBook("readaloud")
    const relativeUri = "03.mp3"
    store.dispatch(bookshelfSlice.actions.isPlayingChanged({ isPlaying: true }))
    playback.getClip.mockResolvedValue(
      mapped ? { relativeUrl: relativeUri, start: 14 } : null,
    )
    playback.getCurrentTrack.mockResolvedValue({ bookUuid, relativeUri })
    playback.getPosition.mockResolvedValue(14)
    const jump = actions.jump({
      ...reader,
      purpose: "chapter",
      origin: chapter(1),
      target: { locator: chapter(3) },
    })
    store.dispatch(jump)
    await vi.waitFor(() =>
      expect(store.getState().passage.navigation?.move?.state).toBe("display"),
    )
    expect(db.updatePosition).not.toHaveBeenCalled()
    const id = jump.payload.id
    if (mapped)
      store.dispatch(
        actions.displayLocatorResolved({ id, locator: sentence(3) }),
      )
    store.dispatch(readerArrivalReported({ id, arrived: true }))
    if (mapped) {
      await vi.waitFor(() =>
        expect(db.updatePosition).toHaveBeenCalledWith(
          expect.objectContaining({ bookUuid, locator: sentence(3) }),
        ),
      )
      expect(playback.seekTo).toHaveBeenCalledWith(relativeUri, 14, true)
    } else {
      await vi.waitFor(() =>
        expect(store.getState().passage.navigation?.move?.state).toBe("failed"),
      )
      expect(db.updatePosition).not.toHaveBeenCalled()
      expect(recordRecentPosition).not.toHaveBeenCalled()
    }
  },
)

test("Continue here saves the preview page that the reader reached after the jump", async () => {
  const store = openBook()
  const jump = actions.jump({
    ...context,
    purpose: "reference",
    origin: chapter(19),
    target: { locator: chapter(8) },
  })
  store.dispatch(jump)
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move?.state).toBe("display"),
  )
  store.dispatch(readerArrivalReported({ id: jump.payload.id, arrived: true }))
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move).toBeNull(),
  )
  store.dispatch(
    bookLocatorChanged({ bookUuid, locator: chapter(9), timestamp: 2 }),
  )
  store.dispatch(actions.command(context, "continue"))
  await vi.waitFor(() => expect(store.getState().passage.navigation).toBeNull())
  expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ bookUuid, locator: chapter(9) }),
  )
})

test("a read-along text detour and its return do not depend on seeking audio", async () => {
  const store = openBook("readaloud")
  const reader: PassageContext = { ...context, format: "readaloud" }
  const origin: ReadiumLocator = {
    ...chapter(19),
    locations: { fragments: ["chapter19-s36"], textStart: 1568 },
  }
  playback.pause.mockResolvedValue(undefined)
  playback.getClip.mockRejectedValue(new Error("Audio is unavailable"))
  const jump = actions.jump({
    ...reader,
    purpose: "reference",
    origin,
    target: { locator: chapter(8) },
  })
  store.dispatch(jump)
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move?.state).toBe("display"),
  )
  store.dispatch(readerArrivalReported({ id: jump.payload.id, arrived: true }))
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move).toBeNull(),
  )
  const back = actions.command(reader, "return")
  store.dispatch(back)
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move).toMatchObject({
      state: "display",
      target: { locator: origin },
    }),
  )
  store.dispatch(readerArrivalReported({ id: back.payload.id, arrived: true }))
  await vi.waitFor(() => expect(store.getState().passage.navigation).toBeNull())
  expect(playback.seekTo).not.toHaveBeenCalled()
  expect(db.updatePosition).not.toHaveBeenCalled()
})

test("listening pauses during a preview and returns to the original audio tick", async () => {
  const store = openBook("readaloud")
  const player: PassageContext = {
    bookUuid,
    format: "readaloud",
    surface: "audio",
  }
  const relativeUri = "audio.m4b"
  let time = 174.267
  playback.getCurrentTrack.mockResolvedValue({ bookUuid, relativeUri })
  playback.getPosition.mockImplementation(async () => time)
  playback.pause.mockResolvedValue(undefined)
  playback.getFragment.mockResolvedValue({ locator: chapter(19) })
  playback.getClip.mockResolvedValue({ relativeUrl: relativeUri, start: 16 })
  playback.seekTo.mockImplementation(
    async (_track: string, position: number) => {
      time = position
    },
  )

  const reference = actions.jump({
    ...player,
    purpose: "reference",
    origin: chapter(19),
    target: { locator: chapter(8) },
  })
  store.dispatch(reference)
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move).toBeNull(),
  )
  expect(playback.pause).toHaveBeenCalled()
  expect(playback.seekTo).toHaveBeenLastCalledWith(relativeUri, 16, true)

  store.dispatch(
    playerClipChanged({
      source: currentClipSource(store),
      readerUsername,
      clip: {
        locator: chapter(8),
        relativeUrl: relativeUri,
        fragmentId: "ref-s8",
        start: 16,
        end: 18,
        duration: 2,
      },
    }),
  )
  store.dispatch(actions.command(player, "return"))
  await vi.waitFor(() => expect(store.getState().passage.navigation).toBeNull())
  expect(playback.seekTo).toHaveBeenLastCalledWith(relativeUri, 174.267, true)
  expect(playback.play).not.toHaveBeenCalled()
  expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ bookUuid, locator: chapter(19) }),
  )
})

test("previewing a reference during playback saves live narration, never the viewed pages", async () => {
  const store = openBook("readaloud")
  const reader: PassageContext = { ...context, format: "readaloud" }
  store.dispatch(bookshelfSlice.actions.isPlayingChanged({ isPlaying: true }))
  const bookmark = actions.jump({
    ...reader,
    purpose: "reference",
    origin: chapter(19),
    target: { locator: chapter(8) },
  })
  store.dispatch(bookmark)
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move?.state).toBe("display"),
  )
  const clip = {
    locator: chapter(20),
    relativeUrl: "audio.m4b",
    fragmentId: "chapter20-s1",
    start: 120,
    end: 124,
    duration: 4,
  }
  store.dispatch(
    playerClipChanged({
      clip,
      source: currentClipSource(store),
      readerUsername,
    }),
  )
  store.dispatch(
    readerArrivalReported({ id: bookmark.payload.id, arrived: true }),
  )
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move).toBeNull(),
  )
  store.dispatch(
    bookLocatorChanged({
      bookUuid,
      locator: chapter(9),
      timestamp: Date.now(),
    }),
  )
  expect(store.getState().passage.navigation).toMatchObject({
    preview: true,
    livePreview: true,
    anchor: { locator: chapter(19) },
    viewport: { locator: chapter(9) },
  })
  expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ bookUuid, locator: chapter(20) }),
  )
  expect(playback.pause).not.toHaveBeenCalled()
  expect(playback.seekTo).not.toHaveBeenCalled()
})

test("a delayed native clip cannot save to another book or a newer opening of the same book", async () => {
  const store = openBook("readaloud")
  addStorytellerEventListeners(store as unknown as AppStore)
  const emitClip = playback.addListener.mock.calls.find(
    ([event]) => event === "clipChanged",
  )![1]
  const firstSource = currentClipSource(store)
  const clip = {
    locator: chapter(20),
    relativeUrl: "audio.m4b",
    fragmentId: "chapter20-s1",
    start: 120,
    end: 124,
    duration: 4,
  }
  function beginOpen(uuid: UUID) {
    return store.dispatch(
      bookshelfSlice.actions.bookOpened({
        bookUuid: uuid,
        format: "readaloud",
      }),
    ).meta.attempt
  }
  function finishOpen(attempt: string) {
    store.dispatch(
      bookshelfSlice.actions.bookOpenSucceeded({
        attempt,
        readerUsername,
        tracks: [],
        trackIndex: 0,
        position: 0,
      }),
    )
  }

  const secondAttempt = beginOpen(anotherBook)
  emitClip({
    ...clip,
    source: {
      bookUuid: anotherBook,
      format: "readaloud",
      attempt: secondAttempt,
    },
  })
  finishOpen(secondAttempt)
  emitClip({ ...clip, source: firstSource })

  finishOpen(beginOpen(bookUuid))
  emitClip({ ...clip, source: firstSource })
  emitClip(clip)
  expect(db.updatePosition).not.toHaveBeenCalled()

  emitClip({ ...clip, source: currentClipSource(store) })
  await vi.waitFor(() =>
    expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith({
      bookUuid,
      locator: clip.locator,
      timestamp: expect.any(Number),
      username: readerUsername,
    }),
  )
})

test("a ready read-along does not persist a clip under a different account or format", () => {
  const store = openBook("readaloud")
  const source = currentClipSource(store)
  const clip = {
    locator: chapter(20),
    relativeUrl: "audio.m4b",
    fragmentId: "chapter20-s1",
    start: 120,
    end: 124,
    duration: 4,
  }
  store.dispatch(
    playerClipChanged({ clip, source, readerUsername: "other reader" }),
  )
  store.dispatch(
    playerClipChanged({
      clip,
      source: { ...source, format: "audiobook" },
      readerUsername,
    }),
  )
  expect(db.updatePosition).not.toHaveBeenCalled()
})

test.each(["preview", "detached"] as const)(
  "Play while %s releases the viewport before resuming without rewind or seek",
  async (away) => {
    const store = openBook("readaloud")
    const reader: PassageContext = { ...context, format: "readaloud" }
    if (away === "preview") {
      const jump = actions.jump({
        ...reader,
        purpose: "reference",
        origin: chapter(19),
        target: { locator: chapter(8) },
      })
      store.dispatch(jump)
      await vi.waitFor(() =>
        expect(store.getState().passage.navigation?.move?.state).toBe(
          "display",
        ),
      )
      store.dispatch(
        readerArrivalReported({ id: jump.payload.id, arrived: true }),
      )
      await vi.waitFor(() =>
        expect(store.getState().passage.navigation?.move).toBeNull(),
      )
    } else {
      store.dispatch(
        actions.narrationDetached({ context: reader, locator: chapter(8) }),
      )
    }
    const play = actions.command(reader, "resume-narration")
    store.dispatch(play)
    expect(playback.play).not.toHaveBeenCalled()
    store.dispatch(
      readerArrivalReported({ id: play.payload.id, arrived: true }),
    )
    await vi.waitFor(() => expect(playback.play).toHaveBeenCalledWith(false))
    expect(store.getState().passage.navigation).toBeNull()
    expect(playback.seekTo).not.toHaveBeenCalled()
    expect(db.updatePosition).not.toHaveBeenCalled()
  },
)

test("Play from here seeks and commits the chosen sentence instead of the preview anchor", async () => {
  const store = openBook("readaloud")
  const reader: PassageContext = { ...context, format: "readaloud" }
  store.dispatch(
    actions.narrationDetached({ context: reader, locator: chapter(8) }),
  )
  const sentence: ReadiumLocator = {
    ...chapter(8),
    locations: { fragments: ["chapter8-s17"] },
  }
  const relativeUri = "audio.m4b"
  let seconds = 180
  playback.getClip.mockResolvedValue({ relativeUrl: relativeUri, start: 17 })
  playback.getCurrentTrack.mockResolvedValue({ bookUuid, relativeUri })
  playback.getPosition.mockImplementation(async () => seconds)
  playback.seekTo.mockImplementation(
    async (_track: string, position: number) => {
      seconds = position
    },
  )
  const play = actions.jump({
    ...reader,
    purpose: "play-here",
    origin: chapter(8),
    target: { locator: sentence },
  })
  store.dispatch(play)
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move?.state).toBe("display"),
  )
  store.dispatch(readerArrivalReported({ id: play.payload.id, arrived: true }))
  await vi.waitFor(() => expect(playback.play).toHaveBeenCalledWith(false))
  expect(seconds).toBe(17)
  expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ bookUuid, locator: sentence }),
  )
  expect(store.getState().passage.navigation).toBeNull()
})

test.each([
  {
    description: "playing on a detached page ahead",
    chapterNumber: 28,
    isPlaying: true,
  },
  {
    description: "paused on a detached page behind",
    chapterNumber: 8,
    isPlaying: false,
  },
  {
    description: "playing on a detached page behind",
    chapterNumber: 8,
    isPlaying: true,
  },
  {
    description: "paused in a reference preview",
    chapterNumber: 6,
    preview: true,
  },
])("double-tap seeks the exact sentence when $description", async (options) => {
  const view = await openTapViewport(options.chapterNumber, options)
  const seek = Promise.withResolvers<void>()
  playback.seekTo.mockImplementation(async (uri: string, seconds: number) => {
    await seek.promise
    await view.applySeek(uri, seconds)
  })

  view.tap()
  await view.reportArrival(true)
  await vi.waitFor(() => expect(playback.seekTo).toHaveBeenCalled())
  view.store.dispatch(
    playerClipChanged({
      source: currentClipSource(view.store),
      readerUsername,
      clip: {
        locator: view.target,
        relativeUrl: view.relativeUri,
        fragmentId: view.target.locations.fragments[0]!,
        start: view.start,
        end: view.start + 2,
        duration: 2,
      },
    }),
  )
  expect(view.navigation()).toMatchObject({
    viewport: { locator: view.origin },
    ...(options.preview ? { preview: true } : { detached: true }),
  })
  expect(view.getSeconds()).toBe(190)
  expect(db.updatePosition).not.toHaveBeenCalled()
  expect(playback.play).not.toHaveBeenCalled()

  seek.resolve()
  await vi.waitFor(() =>
    expect(playback.play).toHaveBeenCalledExactlyOnceWith(false),
  )
  expect(playback.seekTo).toHaveBeenCalledExactlyOnceWith(
    view.relativeUri,
    view.start,
    true,
  )
  expect(view.getSeconds()).toBe(view.start)
  expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ bookUuid, locator: view.target }),
  )
  expect(view.navigation()).toBeNull()
})

test.each([
  "edition",
  "clip",
  "queue",
  "viewport",
  "rejected seek",
  "unconfirmed seek",
] as const)(
  "double-tap retains the viewed passage and writes nothing on failure: %s",
  async (failure) => {
    const view = await openTapViewport(8, {
      preview: failure === "rejected seek",
    })
    if (failure === "edition") db.getBook.mockResolvedValue(null)
    if (failure === "clip") playback.getClip.mockResolvedValue(null)
    if (failure === "queue")
      playback.getCurrentTrack.mockResolvedValue({
        bookUuid: anotherBook,
        relativeUri: view.relativeUri,
      })
    if (failure === "rejected seek")
      playback.seekTo.mockRejectedValue(new Error("Seek rejected"))
    if (failure === "unconfirmed seek")
      playback.seekTo.mockResolvedValue(undefined)
    view.tap()
    if (failure !== "edition" && failure !== "clip" && failure !== "queue")
      await view.reportArrival(failure !== "viewport")
    await vi.waitFor(
      () => expect(view.navigation()?.move?.state).toBe("failed"),
      { timeout: 2_000 },
    )
    expect(view.navigation()).toMatchObject({
      viewport: { locator: view.origin },
      ...(failure === "rejected seek" ? { preview: true } : { detached: true }),
    })
    expect(view.getSeconds()).toBe(190)
    expect(db.updatePosition).not.toHaveBeenCalled()
    expect(playback.play).not.toHaveBeenCalled()
    if (failure !== "rejected seek" && failure !== "unconfirmed seek")
      expect(playback.seekTo).not.toHaveBeenCalled()
    expect(playback.recoverNarrationQueue).not.toHaveBeenCalled()
  },
)

test("Continue restores a missing Android queue for the same opening and plays only the tapped sentence", async () => {
  const view = await openTapViewport(8)
  playback.getCurrentTrack.mockResolvedValueOnce(null)
  view.store.dispatch(
    bookshelfSlice.actions.audioPositionChanged({ position: 190 }),
  )
  view.tap()
  await view.reportArrival(true)
  await vi.waitFor(() => expect(view.navigation()).toBeNull())
  const { tracks, bookOpen } = view.store.getState().bookshelf
  expect(playback.recoverNarrationQueue).toHaveBeenCalledExactlyOnceWith(
    tracks,
    bookOpen!.attempt,
    0,
    190,
  )
  expect(playback.setRate).toHaveBeenCalledWith(1.5)
  expect(view.getSeconds()).toBe(view.start)
  expect(playback.play).toHaveBeenCalledExactlyOnceWith(false)
  expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ locator: view.target, username: readerUsername }),
  )
})

test("a replacement session during queue recovery cannot be sought or started by the previous tap", async () => {
  const view = await openTapViewport(8)
  const pending = Promise.withResolvers<void>()
  playback.getCurrentTrack.mockResolvedValueOnce(null)
  playback.recoverNarrationQueue.mockReturnValueOnce(pending.promise)
  view.tap()
  await vi.waitFor(() =>
    expect(playback.recoverNarrationQueue).toHaveBeenCalledOnce(),
  )
  view.store.dispatch(
    bookshelfSlice.actions.playerAttached({
      bookUuid,
      readerUsername,
      format: "readaloud",
      tracks: view.store.getState().bookshelf.tracks,
    }),
  )
  pending.resolve()
  await setImmediate()
  expect(view.navigation()).toBeNull()
  expect(playback.setRate).not.toHaveBeenCalled()
  expect(playback.seekTo).not.toHaveBeenCalled()
  expect(playback.play).not.toHaveBeenCalled()
  expect(db.updatePosition).not.toHaveBeenCalled()
})

test("an acknowledged play that never starts does not commit; a new tap can start playback", async () => {
  const view = await openTapViewport(8)
  playback.getIsPlaying.mockResolvedValue(false)
  view.tap()
  await view.reportArrival(true)
  await vi.waitFor(
    () => expect(view.navigation()?.move?.state).toBe("failed"),
    {
      timeout: 2_000,
    },
  )
  expect(db.updatePosition).not.toHaveBeenCalled()
  expect(recordRecentPosition).not.toHaveBeenCalled()
  expect(playback.recoverNarrationQueue).not.toHaveBeenCalled()
  playback.getIsPlaying.mockResolvedValue(true)
  view.tap()
  await view.reportArrival(true)
  await vi.waitFor(() => expect(view.navigation()).toBeNull())
  expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ locator: view.target }),
  )
})

test("a rejected start stays retryable without saving or losing the viewed sentence", async () => {
  const view = await openTapViewport(8)
  playback.play.mockRejectedValueOnce(new Error("Player disconnected"))
  view.tap()
  await view.reportArrival(true)
  await vi.waitFor(() => expect(view.navigation()?.move?.state).toBe("failed"))
  view.store.dispatch(
    actions.narrationViewportMeasured({
      context: reader,
      locator: view.target,
      released: false,
      sentenceVisible: true,
    }),
  )
  expect(db.updatePosition).not.toHaveBeenCalled()
  expect(recordRecentPosition).not.toHaveBeenCalled()
  view.store.dispatch(actions.command(reader, "retry"))
  await view.reportArrival(true)
  await vi.waitFor(() => expect(view.navigation()).toBeNull())
  expect(playback.play).toHaveBeenCalledTimes(2)
  expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ locator: view.target }),
  )
})

test("scrolling during lookup retires the stale tap and accepts the next chapter's tap", async () => {
  const view = await openTapViewport(8, { isPlaying: true })
  const pending = Promise.withResolvers<{
    relativeUrl: string
    start: number
  }>()
  playback.getClip.mockReturnValueOnce(pending.promise)
  view.tap()
  await vi.waitFor(() => expect(playback.getClip).toHaveBeenCalledOnce())
  view.store.dispatch(
    bookLocatorChanged({ bookUuid, locator: chapter(9), timestamp: 2 }),
  )
  const next = sentence(9)
  playback.getClip.mockResolvedValueOnce({
    relativeUrl: view.relativeUri,
    start: 95,
  })
  view.tap(next)
  pending.resolve({ relativeUrl: view.relativeUri, start: view.start })
  await view.reportArrival(true)
  await vi.waitFor(() => expect(view.navigation()).toBeNull())
  expect(playback.seekTo).toHaveBeenCalledExactlyOnceWith(
    view.relativeUri,
    95,
    true,
  )
  expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ locator: next }),
  )
})

test("a delayed pause cannot overwrite a successful play-here jump", async () => {
  const view = await openTapViewport(8, { isPlaying: true })
  const pending = Promise.withResolvers<{ locator: ReadiumLocator }>()
  playback.getFragment.mockReturnValueOnce(pending.promise)
  view.store.dispatch(
    bookshelfSlice.actions.isPlayingChanged({ isPlaying: false }),
  )
  await vi.waitFor(() => expect(playback.getFragment).toHaveBeenCalledOnce())
  view.tap()
  await view.reportArrival(true)
  await vi.waitFor(() => expect(view.navigation()).toBeNull())
  pending.resolve({ locator: sentence(19) })
  await setImmediate()
  expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ locator: view.target }),
  )
})

test("a paused page lookup cannot seek back after a successful play-here jump", async () => {
  const view = await openTapViewport(8)
  view.store.dispatch(actions.command(reader, "leave"))
  const pending = Promise.withResolvers<{
    relativeUrl: string
    start: number
  }>()
  playback.getClip.mockReturnValueOnce(pending.promise)
  view.store.dispatch(
    bookLocatorChanged({ bookUuid, locator: chapter(8), timestamp: 2 }),
  )
  await vi.waitFor(() => expect(playback.getClip).toHaveBeenCalledOnce())
  view.tap()
  await view.reportArrival(true)
  await vi.waitFor(() => expect(view.navigation()).toBeNull())
  pending.resolve({ relativeUrl: view.relativeUri, start: 80 })
  await setImmediate()
  expect(view.getSeconds()).toBe(view.start)
  expect(playback.seekTo).toHaveBeenCalledExactlyOnceWith(
    view.relativeUri,
    view.start,
    true,
  )
})

test("double-tap ignores stale, wrong-book, unaligned, and protected selection events", async () => {
  const view = await openTapViewport(28, { isPlaying: true })
  view.tap(sentence(8))
  view.tap(view.target, anotherBook)
  view.tap(view.origin)
  view.store.dispatch(actions.narrationProtectionStarted(reader))
  view.tap()
  expect(view.navigation()).toMatchObject({ detached: true, move: null })
  expect(view.getSeconds()).toBe(190)
  expect(db.updatePosition).not.toHaveBeenCalled()
  expect(playback.seekTo).not.toHaveBeenCalled()
  expect(playback.play).not.toHaveBeenCalled()
})

test("only the first double-tap plays while its seek is in flight", async () => {
  const view = await openTapViewport(28, { isPlaying: true })
  const seek = Promise.withResolvers<void>()
  playback.seekTo.mockImplementation(async (uri: string, seconds: number) => {
    await seek.promise
    await view.applySeek(uri, seconds)
  })
  view.tap()
  view.tap(sentence(28, 18))
  await view.reportArrival(true)
  await vi.waitFor(() => expect(playback.seekTo).toHaveBeenCalled())
  view.tap(sentence(28, 18))
  seek.resolve()
  await vi.waitFor(() =>
    expect(playback.play).toHaveBeenCalledExactlyOnceWith(false),
  )
  expect(playback.seekTo).toHaveBeenCalledExactlyOnceWith(
    view.relativeUri,
    view.start,
    true,
  )
  expect(view.getSeconds()).toBe(view.start)
  expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ bookUuid, locator: view.target }),
  )
})

test("switching books during a double-tap seek never commits or resumes the old sentence", async () => {
  const view = await openTapViewport(8)
  const seek = Promise.withResolvers<void>()
  playback.seekTo.mockImplementation(async (uri: string, seconds: number) => {
    await seek.promise
    await view.applySeek(uri, seconds)
  })
  view.tap()
  await view.reportArrival(true)
  await vi.waitFor(() => expect(playback.seekTo).toHaveBeenCalled())
  view.store.dispatch(
    bookshelfSlice.actions.bookOpened({
      bookUuid: anotherBook,
      format: "readaloud",
    }),
  )
  seek.resolve()
  await setImmediate()
  expect(view.getSeconds()).toBe(view.start)
  expect(view.navigation()).toBeNull()
  expect(db.updatePosition).not.toHaveBeenCalled()
  expect(playback.play).not.toHaveBeenCalled()
})

test("Contents seeks the chapter's measured sentence when the TOC target has no clip", async () => {
  const store = openBook("readaloud")
  const reader: PassageContext = { ...context, format: "readaloud" }
  const target = chapter(25)
  const sentence = { ...target, locations: { fragments: ["chapter25-s1"] } }
  const relativeUri = "audio.m4b"
  let seconds = 25
  playback.getCurrentTrack.mockResolvedValue({ bookUuid, relativeUri })
  playback.getPosition.mockImplementation(async () => seconds)
  playback.getClip.mockImplementation(async (_book, _format, locator) =>
    locator.locations?.fragments?.[0] === "chapter25-s1"
      ? { relativeUrl: relativeUri, start: 180 }
      : null,
  )
  playback.seekTo.mockImplementation(
    async (_track: string, position: number) => {
      seconds = position
    },
  )
  const contents = actions.jump({
    ...reader,
    purpose: "chapter",
    origin: chapter(19),
    target: { locator: target },
  })
  store.dispatch(contents)
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move?.state).toBe("display"),
  )
  store.dispatch(
    actions.displayLocatorResolved({
      id: contents.payload.id,
      locator: sentence,
    }),
  )
  store.dispatch(
    readerArrivalReported({ id: contents.payload.id, arrived: true }),
  )
  await vi.waitFor(() =>
    expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ bookUuid, locator: sentence }),
    ),
  )
  expect(seconds).toBe(180)
  expect(playback.play).not.toHaveBeenCalled()
})

test("Contents during fast playback accepts narration that has already moved past the sought sentence", async () => {
  const store = openBook("readaloud")
  const reader: PassageContext = { ...context, format: "readaloud" }
  const target = sentence(25, 1)
  const relativeUri = "audio.m4b"
  let soughtAt: number | null = null
  playback.getCurrentTrack.mockResolvedValue({ bookUuid, relativeUri })
  // The new track takes a moment to load, then plays on at 2x while the seek
  // is being confirmed.
  playback.getPosition.mockImplementation(async () => {
    const elapsed = soughtAt === null ? 0 : (Date.now() - soughtAt) / 1000
    return elapsed < 0.4 ? 25 : 180 + elapsed * 2
  })
  playback.getClip.mockResolvedValue({ relativeUrl: relativeUri, start: 180 })
  playback.seekTo.mockImplementation(async () => {
    soughtAt = Date.now()
  })
  const contents = actions.jump({
    ...reader,
    purpose: "chapter",
    origin: chapter(19),
    target: { locator: target },
  })
  store.dispatch(contents)
  await vi.waitFor(() =>
    expect(store.getState().passage.navigation?.move?.state).toBe("display"),
  )
  store.dispatch(
    readerArrivalReported({ id: contents.payload.id, arrived: true }),
  )
  await vi.waitFor(
    () =>
      expect(db.updatePosition).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ bookUuid, locator: target }),
      ),
    { timeout: 3000 },
  )
  expect(store.getState().passage.navigation?.move ?? null).toBeNull()
})
