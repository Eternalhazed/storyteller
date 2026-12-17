import { configureStore, type UnknownAction } from "@reduxjs/toolkit"
import { expect, test, vi } from "vitest"

import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { transferFeedbackSlice } from "@/store/slices/transferFeedbackSlice"

import "./downloadListener"
import { listenerMiddleware } from "./listenerMiddleware"

const fixture = vi.hoisted(() => ({
  bookUuid: "00000000-0000-0000-0000-000000000001",
  editionUuid: "00000000-0000-0000-0000-000000000002",
  status: "QUEUED",
  format: "ebook",
  progress: 0,
  archive: false,
  extracted: false,
  audiobook: true,
  request: vi.fn(),
  extract: vi.fn(),
  parse: vi.fn(),
  manifest: vi.fn(),
  clips: vi.fn(),
  repair: vi.fn(),
  refreshMaps: vi.fn(),
}))

vi.mock("@sentry/react-native", () => ({ captureException: vi.fn() }))
vi.mock("@/logger", () => ({ logger: { debug: vi.fn(), error: vi.fn() } }))
vi.mock("react-native", () => ({
  AppState: { currentState: "active" },
  Alert: { alert: vi.fn() },
}))
vi.mock("expo-router", () => ({ router: { navigate: vi.fn() } }))
vi.mock("expo-file-system", () => ({
  File: class {
    exists = true
    parentDirectory = { create: () => {} }
    delete() {
      fixture.archive = false
    }
  },
  Directory: class {
    constructor(readonly uri: string) {}
    create() {
      fixture.extracted = true
    }
  },
}))
vi.mock("expo-file-system/legacy", () => ({
  createDownloadResumable: () => ({
    downloadAsync: fixture.request,
    cancelAsync: vi.fn(),
  }),
}))
vi.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: vi.fn(),
  deactivateKeepAwake: vi.fn(),
}))
vi.mock("@/auth/serverSession", () => ({
  readServerSession: () => ({
    server: { baseUrl: "https://books.example", username: "reader" },
    token: "token",
  }),
}))
vi.mock("@/database/books", () => ({
  getBook: () => ({
    uuid: fixture.bookUuid,
    serverUuid: "server",
    readerUsername: "reader",
    [fixture.format]: {
      uuid: fixture.editionUuid,
      downloadStatus: fixture.status,
    },
  }),
  getNextQueuedDownload: () =>
    fixture.status === "QUEUED"
      ? { bookUuid: fixture.bookUuid, format: fixture.format }
      : undefined,
  getVisibleBookReader: () => "reader",
}))
vi.mock("@/database/db", () => ({
  rawDb: { flushPendingReactiveQueries: vi.fn() },
  db: {
    updateTable: () => ({
      set: (update: { downloadStatus?: string; downloadProgress?: number }) => {
        const write = async () => {
          fixture.status = update.downloadStatus ?? fixture.status
          fixture.progress = update.downloadProgress ?? fixture.progress
          return { numUpdatedRows: 1n }
        }
        const query = {
          where: () => query,
          execute: write,
          executeTakeFirst: write,
        }
        return query
      },
    }),
    selectFrom: () => ({ select: () => ({ where: () => ({}) }) }),
  },
}))
vi.mock("@/modules/readium", () => ({
  Storyteller: { getOverlayClips: fixture.clips },
  buildAudiobookManifest: fixture.manifest,
  extractArchive: fixture.extract,
  openPublication: fixture.parse,
  getPositions: () => [{ href: "chapter.html", type: "text/html" }],
}))
vi.mock("@/store/persistence/files", () => ({
  getLocalBookArchiveUrl: () => "file:///ebook.zip",
  getLocalBookExtractedUrl: () => `file:///${fixture.format}/`,
  getLocalBookFileUrl: (_bookUuid: string, format: string, href: string) =>
    `file:///${format}/${href}`,
  deleteLocalBookFiles: (_bookUuid: string, format: string) => {
    if (format === fixture.format) {
      fixture.archive = false
      fixture.extracted = false
    } else {
      fixture.audiobook = false
    }
  },
}))
vi.mock("@/store/readaloudRepair", () => ({
  requestReadaloudRepair: fixture.repair,
}))
vi.mock("@/store/serverApi", () => ({
  getDownloadUrl: () => "https://books.example/ebook",
  serverApi: { endpoints: { getBook: { matchFulfilled: () => false } } },
}))
vi.mock("@/store/localApi", () => ({
  localApi: {
    endpoints: {
      downloadBook: {
        matchFulfilled: (action: UnknownAction) => action.type === "enqueue",
      },
      cancelDownload: {
        matchFulfilled: () => false,
        matchRejected: () => false,
      },
      deleteBook: { matchFulfilled: () => false, matchRejected: () => false },
      getGlobalPreferences: { matchFulfilled: () => false },
      refreshBookXray: { initiate: () => ({ type: "refresh" }) },
      refreshBookMaps: {
        initiate: (args: unknown) => () => fixture.refreshMaps(args),
      },
    },
    util: {
      updateQueryData: () => ({ type: "update" }),
      invalidateTags: () => ({ type: "invalidate" }),
    },
  },
}))

test("HTTP and extraction failure discard only their partial format before a clean retry", async () => {
  const store = configureStore({
    reducer: {
      bookshelf: bookshelfSlice.reducer,
      transferFeedback: transferFeedbackSlice.reducer,
    },
    middleware: (defaults) => defaults().prepend(listenerMiddleware.middleware),
  })
  fixture.archive = true // Interrupted previous run.
  fixture.extracted = true
  const starts: { archive: boolean; extracted: boolean }[] = []
  fixture.request.mockImplementation(async () => {
    starts.push({ archive: fixture.archive, extracted: fixture.extracted })
    fixture.archive = true
    return { status: starts.length === 1 ? 502 : 200 }
  })
  fixture.extract.mockRejectedValueOnce(new Error("Archive ended early"))
  async function run(status: string) {
    fixture.status = "QUEUED"
    store.dispatch({ type: "enqueue" })
    await vi.waitFor(() => {
      expect(fixture.status).toBe(status)
      expect(store.getState().transferFeedback.download).toBeNull()
    })
  }
  await run("ERROR")
  expect(fixture).toMatchObject({
    archive: false,
    extracted: false,
    audiobook: true,
    progress: 0,
  })
  expect(fixture.extract).not.toHaveBeenCalled()

  await run("ERROR")
  expect(fixture).toMatchObject({
    archive: false,
    extracted: false,
    audiobook: true,
    progress: 0,
  })

  expect(fixture.refreshMaps).not.toHaveBeenCalled()
  await run("DOWNLOADED")
  expect(fixture.refreshMaps).toHaveBeenCalledWith({
    bookUuid: fixture.bookUuid,
  })
  expect(fixture.parse).toHaveBeenCalledWith(
    fixture.editionUuid,
    "file:///ebook/",
  )
  expect(fixture).toMatchObject({
    archive: false,
    extracted: true,
    audiobook: true,
    progress: 100,
  })
  expect(starts).toEqual(
    Array.from({ length: 3 }, () => ({ archive: false, extracted: false })),
  )
})

test("a read-along with an unlisted clip target is repaired instead of becoming downloaded", async () => {
  const store = configureStore({
    reducer: {
      bookshelf: bookshelfSlice.reducer,
      transferFeedback: transferFeedbackSlice.reducer,
    },
    middleware: (defaults) => defaults().prepend(listenerMiddleware.middleware),
  })
  fixture.format = "readaloud"
  fixture.status = "QUEUED"
  fixture.request.mockResolvedValue({ status: 200, headers: {} })
  fixture.extract.mockResolvedValue(undefined)
  fixture.parse.mockResolvedValue({ resources: [] })
  fixture.manifest.mockResolvedValue({ readingOrder: [{ href: "first.m4a" }] })
  fixture.clips.mockResolvedValue([
    { relativeUrl: "first.m4a" },
    { relativeUrl: "missing.m4a" },
  ])

  try {
    store.dispatch({ type: "enqueue" })
    await vi.waitFor(() =>
      expect(fixture.repair).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          bookUuid: fixture.bookUuid,
          reason: "device-error",
          error:
            "The read-along download has narration clips without matching audio tracks.",
        }),
      ),
    )
    expect(fixture).toMatchObject({
      status: "ERROR",
      extracted: false,
      audiobook: true,
      progress: 0,
    })
  } finally {
    fixture.format = "ebook"
  }
})
