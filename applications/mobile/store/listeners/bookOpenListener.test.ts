import { configureStore } from "@reduxjs/toolkit"
import { beforeEach, expect, test, vi } from "vitest"

import {
  type buildAudiobookLocator,
  getAudiobookLocatorPosition,
} from "@/modules/readium/audiobook"
import {
  type ReadiumLocator,
  type StorytellerTrack,
} from "@/modules/readium/src/Readium.types"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { passageSlice } from "@/store/slices/passageSlice"
import { type UUID } from "@/uuid"

import "./bookOpenListener"
import { listenerMiddleware } from "./listenerMiddleware"

const native = vi.hoisted(() => ({
  pause: vi.fn(),
  unload: vi.fn(),
  openPublication: vi.fn(),
  loadTracks: vi.fn(),
  setRate: vi.fn(),
  seekTo: vi.fn(),
  getClip: vi.fn(),
  getOverlayClips: vi.fn(),
  getCurrentTrack: vi.fn(),
  getPosition: vi.fn(),
  getTracks: vi.fn(),
  getIsPlaying: vi.fn(),
  play: vi.fn(),
}))
const storage = vi.hoisted(() => ({
  getBook: vi.fn(),
  updatePosition: vi.fn(),
  removeBookDownloads: vi.fn(),
  refreshMaps: vi.fn(),
  deleteLocalBookFiles: vi.fn(),
}))
const generateTracks = vi.hoisted(() => vi.fn())

vi.mock("@sentry/react-native", () => ({ captureException: vi.fn() }))
vi.mock("@/logger", () => ({ logger: { debug: vi.fn(), error: vi.fn() } }))
vi.mock("expo-file-system", () => ({
  File: class {
    exists = true
  },
}))
vi.mock("@/database/db", () => ({ db: {} }))
vi.mock("@/store/recentPositions", () => ({
  recordRecentPosition: vi.fn(async () => {}),
}))
vi.mock("@/modules/readium", async () => ({
  Storyteller: native,
  ...(await vi.importActual<{
    buildAudiobookLocator: typeof buildAudiobookLocator
  }>("@/modules/readium/audiobook")),
  getClip: native.getClip,
  loadTracks: native.loadTracks,
  openPublication: native.openPublication,
}))
vi.mock("@/database/books", () => ({
  getBook: storage.getBook,
  getPositionsForBook: () => positions,
  getOverlayClipsForBook: () => [{ textResource: "part2.html" }],
  removeBookDownloads: storage.removeBookDownloads,
}))
vi.mock("@/store/tracks", () => ({ generateTracks }))
vi.mock("@/store/persistence/files", () => ({
  getLocalBookExtractedUrl: (_: UUID, format: string) => `file:///${format}/`,
  getLocalBookFileUrl: (_: UUID, format: string, href: string) =>
    `file:///${format}/${href}`,
  deleteLocalBookFiles: storage.deleteLocalBookFiles,
}))
vi.mock("@/store/localApi", () => ({
  localApi: {
    endpoints: {
      refreshBookXray: { initiate: () => ({ type: "refresh" }) },
      refreshBookMaps: {
        initiate: (args: unknown) => () => storage.refreshMaps(args),
      },
      getBook: { initiate: () => () => ({ unwrap: storage.getBook }) },
      getBookPreferences: {
        initiate: () => () => ({
          unwrap: async () => ({ audio: { speed: 1 } }),
        }),
      },
      updatePosition: {
        initiate: (position: unknown) => () => ({
          unwrap: () => storage.updatePosition(position),
        }),
      },
    },
    util: {
      invalidateTags: () => ({ type: "invalidate" }),
      getRunningQueryThunk: () => () => undefined,
    },
  },
}))

const bookUuid = "00000000-0000-0000-0000-000000000001" satisfies UUID
const locator: ReadiumLocator = {
  href: "track.mp3",
  type: "audio/mpeg",
  locations: { totalProgression: 0.24, fragments: ["t=24"] },
}
const positions: ReadiumLocator[] = [0, 0.2, 0.7].map((progress, index) => ({
  href: `part${index + 1}.html`,
  type: "text/html",
  locations: { totalProgression: progress },
}))
function track(format: string, relativeUri = "track.mp3"): StorytellerTrack {
  return {
    bookUuid,
    bookTitle: "The Book",
    title: "Chapter",
    relativeUri,
    uri: `file:///${format}/${relativeUri}`,
    duration: 100,
    mimeType: "audio/mpeg",
    narrator: null,
    author: null,
    coverUri: null,
  }
}

function setup({
  audioTracks = [track("audiobook")],
  initialLocator = locator,
  ebookOnly = false,
}: {
  audioTracks?: StorytellerTrack[]
  initialLocator?: ReadiumLocator
  ebookOnly?: boolean
} = {}) {
  let checkpoint = { locator: initialLocator, timestamp: 1 }
  let nativeQueue: StorytellerTrack[] = []
  let nativeTrack: StorytellerTrack | null = null
  let nativePosition = 0
  let playing = false
  storage.getBook.mockImplementation(async () => ({
    uuid: bookUuid,
    serverUuid: "00000000-0000-0000-0000-000000000002",
    readerUsername: "reader",
    ebook: { downloadStatus: "DOWNLOADED" },
    ...(!ebookOnly && {
      audiobook: {
        downloadStatus: "DOWNLOADED",
        manifest: {
          readingOrder: audioTracks.map(({ relativeUri, duration }) => ({
            href: relativeUri,
            duration,
          })),
        },
      },
      readaloud: { downloadStatus: "DOWNLOADED" },
    }),
    position: checkpoint,
  }))
  storage.updatePosition.mockImplementation(
    async ({ locator, timestamp }: typeof checkpoint) => {
      checkpoint = { locator, timestamp }
    },
  )
  native.loadTracks.mockImplementation(async (tracks: StorytellerTrack[]) => {
    nativeQueue = tracks
    nativeTrack = tracks[0] ?? null
  })
  native.unload.mockImplementation(async () => {
    nativeQueue = []
    nativeTrack = null
    playing = false
  })
  native.getCurrentTrack.mockImplementation(async () => nativeTrack)
  native.getTracks.mockImplementation(async () => nativeQueue)
  native.getPosition.mockImplementation(async () => nativePosition)
  native.seekTo.mockImplementation(async (href: string, position: number) => {
    const found = nativeQueue.find((track) => track.relativeUri === href)
    if (!found) return
    nativeTrack = found
    nativePosition = position
  })
  native.pause.mockImplementation(async () => {
    playing = false
  })
  native.play.mockImplementation(async () => {
    playing = true
  })
  native.getIsPlaying.mockImplementation(async () => playing)
  native.getClip.mockImplementation(async (_, format, saved: ReadiumLocator) =>
    format === "audiobook"
      ? {
          relativeUrl: saved.href,
          start: getAudiobookLocatorPosition(saved),
        }
      : { relativeUrl: "track.mp3", start: 53 },
  )
  native.getOverlayClips.mockResolvedValue([
    { textResource: "part2.html", relativeUrl: "track.mp3", start: 53 },
  ])
  generateTracks.mockImplementation(async (_book, format: string) =>
    format === "audiobook" ? audioTracks : [track(format)],
  )
  const store = configureStore({
    reducer: {
      bookshelf: bookshelfSlice.reducer,
      passage: passageSlice.reducer,
    },
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware().prepend(listenerMiddleware.middleware),
  })
  return {
    dispatch: store.dispatch,
    bookshelf: () => store.getState().bookshelf,
    savedLocator: () => checkpoint.locator,
  }
}

beforeEach(() => vi.resetAllMocks())

test.each([
  "openPublication",
  "generateTracks",
  "loadTracks",
  "seekTo",
] as const)(
  "%s failure settles the exact attempt and allows retrying the same format",
  async (stage) => {
    const { dispatch, bookshelf } = setup()
    const format = stage === "openPublication" ? "ebook" : "audiobook"
    const fault = stage === "generateTracks" ? generateTracks : native[stage]
    fault.mockRejectedValueOnce(new Error("Storage unavailable"))
    const first = dispatch(
      bookshelfSlice.actions.bookOpened({ bookUuid, format }),
    )
    await vi.waitFor(() =>
      expect(bookshelf().bookOpen).toMatchObject({
        phase: "failed",
        attempt: first.meta.attempt,
        format,
        error: "Storage unavailable",
      }),
    )
    expect(bookshelf()).toMatchObject({
      isAudioLoading: false,
      currentlyPlayingBookUuid: null,
      tracks: [],
    })
    const retry = dispatch(
      bookshelfSlice.actions.bookOpened({ bookUuid, format }),
    )
    await vi.waitFor(() =>
      expect(bookshelf().bookOpen).toMatchObject({
        phase: "ready",
        attempt: retry.meta.attempt,
        format,
      }),
    )
    expect(bookshelf().position).toBe(format === "audiobook" ? 24 : 0)
  },
)

test("a slow stale publication open cannot overwrite a newer format of the same title", async () => {
  const { dispatch, bookshelf } = setup()
  const opening = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  native.openPublication.mockImplementationOnce(async () => {
    started.resolve()
    await opening.promise
  })
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "ebook" }))
  await started.promise
  expect(storage.refreshMaps).toHaveBeenCalledWith({ bookUuid })
  const latest = dispatch(
    bookshelfSlice.actions.bookOpened({ bookUuid, format: "audiobook" }),
  )
  expect(native.loadTracks).not.toHaveBeenCalled()
  opening.reject(new Error("Stale publication"))
  await vi.waitFor(() =>
    expect(bookshelf().bookOpen).toMatchObject({
      phase: "ready",
      attempt: latest.meta.attempt,
      format: "audiobook",
    }),
  )
  expect(bookshelf().currentTrack?.uri).toBe("file:///audiobook/track.mp3")
})

test("an unsuccessful read-along switch saves the audiobook place and preserves both standalone copies", async () => {
  const { dispatch, bookshelf } = setup()
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "audiobook" }))
  await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("ready"))
  native.getPosition.mockResolvedValueOnce(53)
  native.seekTo.mockRejectedValueOnce(new Error("Cannot seek"))
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "readaloud" }))
  await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("failed"))
  expect(storage.updatePosition).toHaveBeenCalledWith(
    expect.objectContaining({
      username: "reader",
      locator: expect.objectContaining({
        locations: expect.objectContaining({ fragments: ["t=53"] }),
      }),
    }),
  )
  expect(storage.deleteLocalBookFiles).not.toHaveBeenCalled()
  expect(storage.removeBookDownloads).not.toHaveBeenCalled()
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "readaloud" }))
  await vi.waitFor(() =>
    expect(storage.deleteLocalBookFiles).toHaveBeenCalledWith(
      bookUuid,
      "audiobook",
    ),
  )
  expect(native.getClip).toHaveBeenLastCalledWith(
    expect.anything(),
    "readaloud",
    positions[1],
    positions,
  )
  expect(bookshelf().bookOpen).toMatchObject({
    phase: "ready",
    format: "readaloud",
  })
})

test("migration checkpoints 75% across two tracks, then uses its mapped text position", async () => {
  const { dispatch, bookshelf, savedLocator } = setup({
    audioTracks: [track("audiobook"), track("audiobook", "second.mp3")],
  })
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "audiobook" }))
  await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("ready"))
  await native.seekTo("second.mp3", 50)
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "readaloud" }))
  await vi.waitFor(() =>
    expect(storage.removeBookDownloads).toHaveBeenCalledWith(
      bookUuid,
      "audiobook",
    ),
  )
  expect(storage.updatePosition).toHaveBeenCalledWith(
    expect.objectContaining({
      locator: expect.objectContaining({
        href: "second.mp3",
        locations: {
          fragments: ["t=50"],
          progression: 0.5,
          totalProgression: 0.75,
        },
      }),
    }),
  )
  expect(savedLocator()).toEqual(positions[2])
})

test.each(["empty", "incomplete", "wrong book", "reordered"] as const)(
  "an %s native queue blocks migration but can be checked again on retry",
  async (fault) => {
    const first = track("audiobook")
    const second = track("audiobook", "second.mp3")
    const { dispatch, bookshelf, savedLocator } = setup({
      audioTracks: [first, second],
    })
    dispatch(
      bookshelfSlice.actions.bookOpened({ bookUuid, format: "audiobook" }),
    )
    await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("ready"))
    await native.seekTo("second.mp3", 50)
    const invalidQueues = {
      empty: [],
      incomplete: [second],
      "wrong book": [
        { ...first, bookUuid: "00000000-0000-0000-0000-000000000003" },
        second,
      ],
      reordered: [second, first],
    }
    native.getTracks.mockResolvedValueOnce(invalidQueues[fault])
    dispatch(
      bookshelfSlice.actions.bookOpened({ bookUuid, format: "readaloud" }),
    )
    await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("failed"))
    expect(savedLocator()).toEqual(locator)
    expect(storage.removeBookDownloads).not.toHaveBeenCalled()
    expect(await native.getCurrentTrack()).toEqual(second)

    dispatch(
      bookshelfSlice.actions.bookOpened({ bookUuid, format: "readaloud" }),
    )
    await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("ready"))
    expect(savedLocator()).toEqual(positions[2])
  },
)

test.each(["rejected", "ignored"] as const)(
  "a %s checkpoint cannot unload the source or let retry skip the checkpoint",
  async (fault) => {
    const { dispatch, bookshelf, savedLocator } = setup()
    dispatch(
      bookshelfSlice.actions.bookOpened({ bookUuid, format: "audiobook" }),
    )
    await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("ready"))
    await native.seekTo("track.mp3", 78)
    if (fault === "rejected")
      storage.updatePosition.mockRejectedValueOnce(
        new Error("Cannot write checkpoint"),
      )
    else storage.updatePosition.mockResolvedValueOnce(undefined)
    dispatch(
      bookshelfSlice.actions.bookOpened({ bookUuid, format: "readaloud" }),
    )
    await vi.waitFor(() =>
      expect(bookshelf().bookOpen).toMatchObject({
        phase: "failed",
        format: "readaloud",
      }),
    )
    expect(savedLocator()).toEqual(locator)
    expect(await native.getCurrentTrack()).toEqual(track("audiobook"))
    expect(storage.removeBookDownloads).not.toHaveBeenCalled()

    dispatch(
      bookshelfSlice.actions.bookOpened({ bookUuid, format: "readaloud" }),
    )
    await vi.waitFor(() =>
      expect(storage.removeBookDownloads).toHaveBeenCalledWith(
        bookUuid,
        "audiobook",
      ),
    )
    expect(savedLocator()).toEqual(positions[2])
  },
)

test.each(["rejected", "ignored"] as const)(
  "a %s resume leaves the audiobook checkpoint intact and must succeed on retry",
  async (fault) => {
    const { dispatch, bookshelf, savedLocator } = setup()
    dispatch(
      bookshelfSlice.actions.bookOpened({ bookUuid, format: "audiobook" }),
    )
    await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("ready"))
    await native.seekTo("track.mp3", 78)
    await native.play(false)
    if (fault === "rejected")
      native.play.mockRejectedValueOnce(new Error("Cannot resume audio"))
    else native.play.mockResolvedValueOnce(undefined)
    dispatch(
      bookshelfSlice.actions.bookOpened({
        bookUuid,
        format: "readaloud",
        resumePlayback: true,
      }),
    )
    await vi.waitFor(
      () =>
        expect(bookshelf().bookOpen).toMatchObject({
          phase: "failed",
          error:
            fault === "rejected"
              ? "Cannot resume audio"
              : "The player did not resume playback.",
        }),
      { timeout: 2_000 },
    )
    expect(savedLocator()).toMatchObject({
      href: "track.mp3",
      locations: { fragments: ["t=78"], totalProgression: 0.78 },
    })
    expect(storage.removeBookDownloads).not.toHaveBeenCalled()
    expect(storage.deleteLocalBookFiles).not.toHaveBeenCalled()

    // The route's Retry button does not supply the original resume flag.
    dispatch(
      bookshelfSlice.actions.bookOpened({ bookUuid, format: "readaloud" }),
    )
    await vi.waitFor(() =>
      expect(storage.removeBookDownloads).toHaveBeenCalledWith(
        bookUuid,
        "audiobook",
      ),
    )
    expect(bookshelf()).toMatchObject({
      isPlaying: true,
      currentlyPlayingFormat: "readaloud",
    })
    expect(savedLocator()).toEqual(positions[2])
  },
)

test("a mapped clip without its track fails and the audiobook still opens at its checkpoint", async () => {
  const { dispatch, bookshelf, savedLocator } = setup()
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "audiobook" }))
  await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("ready"))
  await native.seekTo("track.mp3", 78)
  native.getClip.mockResolvedValueOnce({
    relativeUrl: "missing.mp3",
    start: 53,
  })
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "readaloud" }))
  await vi.waitFor(() =>
    expect(bookshelf().bookOpen).toMatchObject({
      phase: "failed",
      error: "The saved position refers to an unavailable audio clip.",
    }),
  )
  expect(storage.removeBookDownloads).not.toHaveBeenCalled()

  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "audiobook" }))
  await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("ready"))
  expect(bookshelf().currentTrack?.uri).toBe("file:///audiobook/track.mp3")
  expect(bookshelf().position).toBe(78)
  expect(savedLocator().href).toBe("track.mp3")
})

test("switching during an ordinary preview uses the saved place, not the preview playhead", async () => {
  const { dispatch, bookshelf } = setup()
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "audiobook" }))
  await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("ready"))
  await native.seekTo("track.mp3", 78)
  dispatch(
    passageSlice.actions.jump({
      bookUuid,
      format: "audiobook",
      surface: "audio",
      purpose: "reference",
      origin: locator,
      target: { audio: { relativeUri: "track.mp3", seconds: 78 } },
    }),
  )
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "readaloud" }))
  await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("ready"))
  expect(native.getClip).toHaveBeenLastCalledWith(
    expect.anything(),
    "readaloud",
    positions[1],
    positions,
  )
})

test("a legacy read-along with an unplayable later clip cannot retire standalone copies", async () => {
  const { dispatch, bookshelf } = setup()
  native.getOverlayClips.mockResolvedValueOnce([
    { textResource: "part2.html", relativeUrl: "track.mp3", start: 53 },
    { textResource: "part3.html", relativeUrl: "missing.mp3", start: 0 },
  ])
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "readaloud" }))
  await vi.waitFor(() =>
    expect(bookshelf().bookOpen).toMatchObject({
      phase: "failed",
      error:
        "This read-along has narration clips without matching audio tracks.",
    }),
  )
  expect(storage.removeBookDownloads).not.toHaveBeenCalled()
})

test("an ebook-only edition opens at its text checkpoint without narration", async () => {
  const { dispatch, bookshelf, savedLocator } = setup({
    ebookOnly: true,
    initialLocator: positions[1]!,
  })
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "ebook" }))
  await vi.waitFor(() =>
    expect(bookshelf().bookOpen).toMatchObject({
      phase: "ready",
      format: "ebook",
    }),
  )
  expect(bookshelf().tracks).toEqual([])
  expect(savedLocator()).toEqual(positions[1])
})

test("a saved audiobook time without a representable book progression cannot retire its source", async () => {
  const invalidLocator = { ...locator, locations: { fragments: ["t=24"] } }
  const { dispatch, bookshelf, savedLocator } = setup({
    initialLocator: invalidLocator,
  })
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "readaloud" }))
  await vi.waitFor(() =>
    expect(bookshelf().bookOpen).toMatchObject({
      phase: "failed",
      error: "Could not convert the saved audiobook position.",
    }),
  )
  expect(savedLocator()).toEqual(invalidLocator)
  expect(storage.removeBookDownloads).not.toHaveBeenCalled()
})

test("a native speed rejection gives a readable retry and retains the download", async () => {
  const { dispatch, bookshelf } = setup()
  native.setRate.mockRejectedValueOnce(
    new Error("Call to function rejected.\nCaused by: IllegalStateException"),
  )
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "audiobook" }))
  await vi.waitFor(() =>
    expect(bookshelf().bookOpen).toMatchObject({
      phase: "failed",
      error: "The audio player couldn’t start. Try opening the book again.",
    }),
  )
  expect(storage.removeBookDownloads).not.toHaveBeenCalled()
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "audiobook" }))
  await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("ready"))
  expect(bookshelf().position).toBe(24)
})

test("a silent native seek no-op is a recoverable failure, not a ready player", async () => {
  const { dispatch, bookshelf } = setup()
  native.seekTo.mockResolvedValueOnce(undefined)
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "audiobook" }))
  await vi.waitFor(
    () =>
      expect(bookshelf().bookOpen).toMatchObject({
        phase: "failed",
        error: "The player did not reach the saved position.",
      }),
    { timeout: 2_000 },
  )
  expect(bookshelf().tracks).toEqual([])
})

test("removing the ebook leaves same-title audiobook playback untouched", async () => {
  const { dispatch, bookshelf } = setup()
  dispatch(bookshelfSlice.actions.bookOpened({ bookUuid, format: "audiobook" }))
  await vi.waitFor(() => expect(bookshelf().bookOpen?.phase).toBe("ready"))
  dispatch(bookshelfSlice.actions.isPlayingChanged({ isPlaying: true }))
  dispatch(bookshelfSlice.actions.bookDeleted({ bookUuid, format: "ebook" }))
  expect(bookshelf()).toMatchObject({
    currentlyPlayingFormat: "audiobook",
    position: 24,
    isPlaying: true,
  })
  expect(bookshelf().currentTrack?.uri).toBe("file:///audiobook/track.mp3")
})
