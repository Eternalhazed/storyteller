import { createApi } from "@reduxjs/toolkit/query/react"
import * as SecureStore from "expo-secure-store"
import { current } from "immer"

import { type Xray } from "@storyteller/xray/view"

import { withServerSession } from "@/auth/serverSession"
import { type HighlightTint } from "@/colors"
import {
  getBookPreferences,
  updateBookPreference,
} from "@/database/bookPreferences"
import {
  type Bookmark,
  createBookmark,
  deleteBookmarks,
  getBookBookmarks,
} from "@/database/bookmarks"
import {
  type BookWithRelations,
  addBookToDownloadQueue,
  bookQuery,
  deleteBook,
  getBook,
  getBooks,
  getOverlayClipsForBook,
  getPositionsForBook,
  removeBookDownloads,
  updateBookStatus,
} from "@/database/books"
import {
  type Collection,
  getCollection,
  getCollections,
} from "@/database/collections"
import { camelCaseRows } from "@/database/converters/camel"
import { parseArray } from "@/database/converters/json"
import { type Creator, getCreator } from "@/database/creators"
import { rawDb } from "@/database/db"
import {
  type Highlight,
  createHighlight,
  deleteHighlight,
  getBookHighlights,
  getHighlight,
  updateHighlight,
} from "@/database/highlights"
import { updateBookPosition } from "@/database/positions"
import {
  type AppearanceEdit,
  getPreferences,
  saveAppearance,
  updatePreference,
} from "@/database/preferences"
import {
  type BookPreferences,
  type Preferences,
} from "@/database/preferencesTypes"
import { type Series, getSeries } from "@/database/series"
import {
  type Server,
  createServer,
  deleteServer,
  getServer,
  getServers,
} from "@/database/servers"
import { type Shelf, changeShortlist, getShelves } from "@/database/shelves"
import { type Status, getStatuses } from "@/database/statuses"
import { type Tag, getTag } from "@/database/tags"
import { deepEquals } from "@/deepEquals"
import { describeError } from "@/describeError"
import {
  type ReadiumClip,
  type ReadiumLocator,
} from "@/modules/readium/src/Readium.types"
import { type UUID, randomUUID } from "@/uuid"

import { matchesBookFormat, runBookOperation } from "./bookOperations"
import { stopBookPlayback } from "./bookPlayback"
import { downloadLifecycle } from "./downloadLifecycle"
import { getProgress } from "./finish"
import { NEARLY_DONE_FROM, percent, timeAgo } from "./homeSections"
import { isStandaloneAudiobookLocator } from "./locatorFormat"
import {
  type ShortlistChange,
  applyShortlistChange,
  getShortlists,
} from "./shortlist"
import type { RootState } from "./appState"
import {
  type BookMap,
  readLocalBookMaps,
  refreshLocalBookMaps,
} from "./persistence/bookMaps"
import { deleteLocalBookFiles } from "./persistence/files"
import {
  readLocalBookXray,
  readLocalBookXrayMetadata,
  writeLocalBookXray,
} from "./persistence/xray"
import { shouldDeleteBookXray } from "./persistence/xrayCache"
import { bookshelfSlice } from "./slices/bookshelfSlice"
import { holdsPlayerPosition } from "./slices/passageSlice"
import { transferFeedbackSlice } from "./slices/transferFeedbackSlice"

function changesListPosition(
  books: BookWithRelations[],
  book: BookWithRelations,
  locator: ReadiumLocator,
  timestamp: number,
) {
  const position = book.position
  if (!position) return true
  const before = getProgress(position.locator)
  const after = getProgress(locator)
  if (
    percent(before) !== percent(after) ||
    before > 0 !== after > 0 ||
    before >= NEARLY_DONE_FROM !== after >= NEARLY_DONE_FROM ||
    isStandaloneAudiobookLocator(position.locator) !==
      isStandaloneAudiobookLocator(locator) ||
    timeAgo(position.timestamp, timestamp) !== timeAgo(timestamp, timestamp)
  )
    return true

  // Recently opened and Progress sort on exact values, including ties.
  const low = Math.min(before, after)
  const high = Math.max(before, after)
  return books.some((other) => {
    if (other === book || !other.position) return false
    const last = other.position.timestamp
    if (
      timestamp > position.timestamp &&
      position.timestamp <= last &&
      last <= timestamp
    )
      return true
    if (before === after) return false
    const progress = getProgress(other.position.locator)
    return low <= progress && progress <= high
  })
}

export const localApi = createApi({
  reducerPath: "localApi",
  baseQuery: () => ({
    data: null,
  }),
  tagTypes: [
    "Books",
    "Highlights",
    "Bookmarks",
    "BookPreferences",
    "Preferences",
    "Servers",
    "ServerAccessTokens",
    "Collections",
    "Creators",
    "Series",
    "Tags",
    "Xray",
    "BookMaps",
    "Shelves",
  ],
  endpoints: (build) => ({
    listShelves: build.query<Shelf[], void>({
      async queryFn() {
        return { data: await getShelves() }
      },
      providesTags: ["Shelves"],
    }),
    updateShortlist: build.mutation<
      Shelf | null,
      { bookUuid: UUID; serverUuid: UUID; change: ShortlistChange }
    >({
      async queryFn(args) {
        try {
          return { data: await changeShortlist(args) }
        } catch (error) {
          return { error: String(error) }
        }
      },
      onQueryStarted({ bookUuid, serverUuid, change }, { dispatch, getState }) {
        const servers = localApi.endpoints.listServers.select()(
          getState() as RootState,
        ).data
        const username = servers?.find(
          (server) => server.uuid === serverUuid,
        )?.username
        if (!username) return
        dispatch(
          localApi.util.updateQueryData("listShelves", undefined, (draft) => {
            const shortlist = getShortlists(draft).find(
              (shelf) => shelf.serverUuid === serverUuid,
            )
            if (shortlist) {
              shortlist.bookUuids = applyShortlistChange(
                shortlist.bookUuids,
                bookUuid,
                change,
              )
              shortlist.dirty = "true"
            } else if (change === "add" || change === "toggle") {
              const now = new Date().toISOString()
              draft.push({
                uuid: randomUUID(),
                remoteUuid: null,
                serverUuid,
                username,
                name: "Shortlist",
                kind: "manual",
                position:
                  Math.max(-1, ...draft.map((shelf) => shelf.position)) + 1,
                bookUuids: [bookUuid],
                syncedBookUuids: [],
                dirty: "true",
                createdAt: now,
                updatedAt: now,
              })
            }
          }),
        )
      },
      // Refetch persisted state on both success and failure. Unlike undoing an
      // optimistic patch, this cannot roll back a newer overlapping edit.
      invalidatesTags: ["Shelves"],
    }),
    getServerAccessToken: build.query<
      string | null,
      { serverUuid: UUID; username?: string | null }
    >({
      async queryFn({ serverUuid }) {
        return {
          data: await SecureStore.getItemAsync(`server.${serverUuid}.token`),
        }
      },
      providesTags: (_, _err, { serverUuid }) => [
        { type: "ServerAccessTokens", id: serverUuid },
      ],
    }),
    listBooks: build.query<BookWithRelations[], void>({
      async queryFn() {
        return { data: await getBooks() }
      },
      providesTags: ["Books"],
      onCacheEntryAdded: async (
        _,
        { updateCachedData, cacheDataLoaded, cacheEntryRemoved },
      ) => {
        try {
          await cacheDataLoaded
        } catch {
          // no-op in case `cacheEntryRemoved` resolves before `cacheDataLoaded`,
          // in which case `cacheDataLoaded` will throw
        }

        const query = bookQuery().compile()
        const unsubscribe = rawDb.reactiveExecute({
          query: query.sql,
          arguments: query.parameters as unknown[],
          fireOn: [
            {
              table: "book",
            },
            { table: "server" },
            { table: "account_book" },
            { table: "book_to_status" },
            { table: "book_to_collection" },
            {
              table: "creator",
            },
            {
              table: "series",
            },
            {
              table: "collection",
            },
            {
              table: "status",
            },
            {
              table: "ebook",
            },
            {
              table: "audiobook",
            },
            {
              table: "readaloud",
            },
          ],
          callback(reactiveResult) {
            updateCachedData((draft) => {
              const updated: BookWithRelations[] = camelCaseRows(
                parseArray(reactiveResult.rows),
              )
              const previous = current(draft)
              let byUuid: Map<UUID, BookWithRelations> | undefined
              let changed = previous.length !== updated.length
              for (const [index, book] of updated.entries()) {
                let old = previous[index]
                if (old?.uuid !== book.uuid) {
                  changed = true
                  byUuid ??= new Map(previous.map((row) => [row.uuid, row]))
                  old = byUuid.get(book.uuid)
                }
                if (old && deepEquals(old, book)) updated[index] = old
                else changed = true
              }
              return changed ? updated : undefined
            })
          },
        })

        await cacheEntryRemoved

        unsubscribe()
      },
    }),
    getBook: build.query<BookWithRelations | null, { uuid: UUID }>({
      async queryFn({ uuid }) {
        return { data: await getBook(uuid) }
      },
      // Tagged by the asked-for book even when it is not here yet: a book
      // just delivered by a request is saved after this query first ran, and
      // its "not found" must refresh when the books are invalidated.
      providesTags: (_result, _error, { uuid }) => [
        { type: "Books", id: uuid },
      ],
    }),
    getBookXray: build.query<Xray | null, { bookUuid: UUID }>({
      async queryFn({ bookUuid }) {
        return { data: await readLocalBookXray(bookUuid) }
      },
      providesTags: (_, _err, { bookUuid }) => [{ type: "Xray", id: bookUuid }],
    }),
    refreshBookXray: build.mutation<boolean, { bookUuid: UUID }>({
      async queryFn({ bookUuid }, { dispatch }) {
        try {
          const book = await getBook(bookUuid)
          if (!book?.serverUuid) return { data: false }

          const server = await getServer(book.serverUuid)
          const token = await SecureStore.getItemAsync(
            `server.${server.uuid}.token`,
          )
          if (!token) return { data: false }

          const cached = await readLocalBookXrayMetadata(bookUuid)
          const response = await fetch(
            new URL(
              `/api/v2/books/${bookUuid}/xray`,
              server.baseUrl,
            ).toString(),
            {
              credentials: "omit",
              headers: {
                Authorization: `Bearer ${token}`,
                ...(cached?.etag && { "If-None-Match": cached.etag }),
              },
            },
          )
          if (response.status !== 200) return { data: false }

          const json = await response.text()

          // A download may have been removed while the request was in flight.
          const currentBook = await getBook(bookUuid)
          if (
            currentBook?.serverUuid !== book.serverUuid ||
            (currentBook.ebook?.downloadStatus !== "DOWNLOADED" &&
              currentBook.readaloud?.downloadStatus !== "DOWNLOADED")
          ) {
            return { data: false }
          }

          const xray = await writeLocalBookXray(bookUuid, {
            json,
            etag: response.headers.get("ETag"),
          })
          // Keep this parsed object in the query cache; a tag invalidation
          // would immediately read and parse the same new JSON a second time.
          await dispatch(
            localApi.util.upsertQueryData("getBookXray", { bookUuid }, xray),
          )
          return { data: true }
        } catch {
          // X-Ray is optional; retain the last local copy on any failure.
          return { data: false }
        }
      },
    }),
    getBookMaps: build.query<BookMap[], { bookUuid: UUID }>({
      async queryFn({ bookUuid }) {
        return { data: await readLocalBookMaps(bookUuid) }
      },
      keepUnusedDataFor: 0,
      providesTags: (_, _err, { bookUuid }) => [
        { type: "BookMaps", id: bookUuid },
      ],
    }),
    refreshBookMaps: build.mutation<boolean, { bookUuid: UUID }>({
      async queryFn({ bookUuid }) {
        return { data: await refreshLocalBookMaps(bookUuid) }
      },
      invalidatesTags: (changed, _err, { bookUuid }) =>
        changed ? [{ type: "BookMaps", id: bookUuid }] : [],
    }),
    getBookOverlayClips: build.query<ReadiumClip[] | null, { bookUuid: UUID }>({
      async queryFn({ bookUuid }) {
        return { data: await getOverlayClipsForBook(bookUuid) }
      },
    }),
    getBookPositions: build.query<
      ReadiumLocator[] | null,
      { bookUuid: UUID; format: "ebook" | "readaloud" }
    >({
      async queryFn({ bookUuid, format }) {
        return { data: await getPositionsForBook(bookUuid, format) }
      },
    }),
    downloadBook: build.mutation<
      null,
      { bookUuid: UUID; format: "ebook" | "audiobook" | "readaloud" }
    >({
      async queryFn({ bookUuid, format }) {
        const book = await getBook(bookUuid)
        if (
          !book?.serverUuid ||
          !book[format] ||
          book[format]!.downloadStatus === "DOWNLOADED" ||
          downloadLifecycle.isReserved({ bookUuid, format }) ||
          (downloadLifecycle.active?.bookUuid === bookUuid &&
            downloadLifecycle.active.format === format) ||
          (format === "readaloud" && book.readaloud?.status !== "ALIGNED")
        ) {
          return { data: null }
        }
        await addBookToDownloadQueue(bookUuid, format)

        return { data: null }
      },
      invalidatesTags: ["Books"],
    }),
    cancelDownload: build.mutation<
      null,
      { bookUuid: UUID; format: "ebook" | "audiobook" | "readaloud" }
    >({
      async queryFn({ bookUuid, format }, { dispatch }) {
        const book = await getBook(bookUuid)
        if (
          !book?.[format] ||
          !["DOWNLOADING", "QUEUED", "PAUSED"].includes(
            book[format]!.downloadStatus,
          )
        ) {
          return { data: null }
        }
        const cancelled = await downloadLifecycle.cancel(
          { bookUuid, format },
          async () => {
            await removeBookDownloads(bookUuid, format)
            const removeXray = shouldDeleteBookXray(
              format,
              await getBook(bookUuid),
            )
            await deleteLocalBookFiles(bookUuid, format, removeXray)
            if (removeXray) {
              dispatch(
                localApi.util.invalidateTags([
                  { type: "Xray", id: bookUuid },
                  { type: "BookMaps", id: bookUuid },
                ]),
              )
            }
          },
          () => {
            if (
              downloadLifecycle.active?.bookUuid === bookUuid &&
              downloadLifecycle.active.format === format
            ) {
              dispatch(
                transferFeedbackSlice.actions.bookDownloadChanged({
                  bookUuid,
                  format,
                  phase: "cancelling",
                }),
              )
            }
          },
        )
        if (!cancelled) {
          return {
            error: "This download is being prepared and cannot be cancelled.",
          }
        }
        return { data: null }
      },
      invalidatesTags: ["Books"],
    }),
    deleteBook: build.mutation<
      null,
      {
        bookUuid: UUID
        format?: "ebook" | "readaloud" | "audiobook"
        deleteRecord?: boolean
      }
    >({
      async queryFn(
        { bookUuid, format, deleteRecord = false },
        { dispatch, getState },
      ) {
        const target = { bookUuid, format: deleteRecord ? undefined : format }
        const requestedState = getState() as RootState
        try {
          const removed = await runBookOperation(() =>
            downloadLifecycle.withRemoval(target, async () => {
              const state = getState() as RootState
              const selected = state.bookshelf.bookOpen
              // A pending route open may change the Redux selection before it
              // can acquire the native player. The original format still owns
              // the player until it is unloaded.
              const playbackState =
                selected?.phase === "ready" ? state : requestedState
              const open = playbackState.bookshelf.bookOpen
              if (!(await getBook(bookUuid)))
                throw new Error(
                  "This book is not available for the current reader.",
                )
              if (open?.phase === "ready" && matchesBookFormat(target, open)) {
                const nav = playbackState.passage.navigation
                const preview =
                  nav?.context.bookUuid === bookUuid && holdsPlayerPosition(nav)
                await stopBookPlayback(
                  dispatch,
                  localApi.endpoints.updatePosition,
                  preview ? undefined : open,
                  true,
                )
              }

              const latest = (getState() as RootState).bookshelf.bookOpen
              if (latest && matchesBookFormat(target, latest)) {
                dispatch(bookshelfSlice.actions.bookDeleted(target))
              }

              if (!deleteRecord)
                await removeBookDownloads(bookUuid, target.format)
              const removeXray =
                deleteRecord ||
                shouldDeleteBookXray(target.format, await getBook(bookUuid))
              await deleteLocalBookFiles(bookUuid, target.format, removeXray)
              if (deleteRecord) await deleteBook(bookUuid)
              if (removeXray)
                dispatch(
                  localApi.util.invalidateTags([
                    { type: "Xray", id: bookUuid },
                    { type: "BookMaps", id: bookUuid },
                  ]),
                )
            }),
          )
          return removed
            ? { data: null }
            : { error: "Wait for this download to finish before removing it." }
        } catch (error) {
          return { error: describeError(error) }
        }
      },
      invalidatesTags: ["Books"],
    }),
    getBookPreferences: build.query<BookPreferences, { uuid: UUID }>({
      async queryFn({ uuid }) {
        return { data: await getBookPreferences(uuid) }
      },
    }),
    updateBookPreference: build.mutation<
      null,
      {
        bookUuid: UUID
        name: keyof BookPreferences
        value: BookPreferences[keyof BookPreferences]
      }
    >({
      async queryFn({ bookUuid, name, value }) {
        await updateBookPreference(bookUuid, name, value)
        return { data: null }
      },
      async onQueryStarted(
        { bookUuid, name, value },
        { dispatch, queryFulfilled },
      ) {
        const patch = dispatch(
          localApi.util.updateQueryData(
            "getBookPreferences",
            { uuid: bookUuid },
            (draft) => {
              if (!draft) return

              return {
                ...draft,
                [name]: value,
              }
            },
          ),
        )

        try {
          await queryFulfilled
        } catch {
          patch.undo()
        }
      },
    }),
    getGlobalPreferences: build.query<Preferences, void>({
      async queryFn() {
        const preferences = await getPreferences()
        return { data: preferences }
      },
      providesTags: ["Preferences"],
    }),
    updateGlobalPreference: build.mutation<
      null,
      { name: keyof Preferences; value: Preferences[keyof Preferences] }
    >({
      async queryFn({ name, value }) {
        await updatePreference(name, value)
        return { data: null }
      },
      async onQueryStarted({ name, value }, { dispatch, queryFulfilled }) {
        const patch = dispatch(
          localApi.util.updateQueryData(
            "getGlobalPreferences",
            undefined,
            (draft) => {
              if (!draft) return

              return {
                ...draft,
                [name]: value,
              }
            },
          ),
        )

        try {
          await queryFulfilled
        } catch {
          patch.undo()
        }
      },
    }),
    saveAppearance: build.mutation<null, AppearanceEdit>({
      async queryFn(edit) {
        try {
          await saveAppearance(edit)
          return { data: null }
        } catch (error) {
          return { error: describeError(error) }
        }
      },
    }),
    createHighlight: build.mutation<
      null,
      {
        bookUuid: UUID
        highlightId: UUID
        color: HighlightTint
        locator: ReadiumLocator
      }
    >({
      async queryFn({ bookUuid, highlightId, color, locator }) {
        await createHighlight({
          uuid: highlightId,
          bookUuid,
          color,
          locator: JSON.stringify(locator),
        })
        return { data: null }
      },
      invalidatesTags: ["Highlights"],
    }),
    updateHighlight: build.mutation<
      null,
      { highlightId: UUID; color: HighlightTint }
    >({
      async queryFn({ highlightId, color }) {
        await updateHighlight(highlightId, { color })
        return { data: null }
      },
      invalidatesTags: ["Highlights"],
    }),
    deleteHighlight: build.mutation<null, { uuid: UUID }>({
      async queryFn({ uuid }) {
        await deleteHighlight(uuid)
        return { data: null }
      },
      invalidatesTags: ["Highlights"],
    }),
    getHighlight: build.query<Highlight | null, { uuid: UUID }>({
      async queryFn({ uuid }) {
        return { data: await getHighlight(uuid) }
      },
      providesTags: () => ["Highlights"],
    }),
    getBookHighlights: build.query<Highlight[], { bookUuid: UUID }>({
      async queryFn({ bookUuid }) {
        const highlights = await getBookHighlights(bookUuid)
        return {
          data: highlights.sort((a, b) =>
            compareLocators(a.locator, b.locator),
          ),
        }
      },
      providesTags: () => ["Highlights"],
    }),
    getBookBookmarks: build.query<Bookmark[], { bookUuid: UUID }>({
      async queryFn({ bookUuid }) {
        const bookmarks = await getBookBookmarks(bookUuid)
        return {
          data: bookmarks.sort((a, b) => compareLocators(a.locator, b.locator)),
        }
      },
      providesTags: () => ["Bookmarks"],
    }),
    createBookmark: build.mutation<
      null,
      { uuid: UUID; bookUuid: UUID; locator: ReadiumLocator }
    >({
      async queryFn({ uuid, bookUuid, locator }) {
        await createBookmark({
          uuid,
          bookUuid,
          locator: JSON.stringify(locator),
        })
        return { data: null }
      },
      invalidatesTags: ["Bookmarks"],
    }),
    deleteBookmarks: build.mutation<
      null,
      { bookUuid: UUID; bookmarkUuids: UUID[] }
    >({
      async queryFn({ bookUuid, bookmarkUuids }) {
        await deleteBookmarks(bookUuid, bookmarkUuids)
        return { data: null }
      },
      invalidatesTags: ["Bookmarks"],
    }),
    listStatuses: build.query<Status[], void>({
      async queryFn() {
        return { data: await getStatuses() }
      },
    }),
    updateStatus: build.mutation<null, { bookUuid: UUID; statusUuid: UUID }>({
      async queryFn({ bookUuid, statusUuid }) {
        await updateBookStatus(bookUuid, statusUuid)
        return { data: null }
      },
      invalidatesTags: (_result, _error, { bookUuid }) => [
        "Books",
        { type: "Books", id: bookUuid },
      ],
    }),
    updatePosition: build.mutation<
      null,
      {
        bookUuid: UUID
        locator: ReadiumLocator
        timestamp: number
        username?: string
      }
    >({
      async queryFn({ bookUuid, locator, timestamp, username }) {
        await updateBookPosition(
          bookUuid,
          {
            locator: JSON.stringify(locator),
            timestamp,
          },
          username,
        )
        return { data: null }
      },
      async onQueryStarted(
        { bookUuid, locator, timestamp, username },
        { dispatch, queryFulfilled, getState },
      ) {
        const selectBook = localApi.endpoints.getBook.select({ uuid: bookUuid })
        const owner =
          username ?? selectBook(getState() as RootState).data?.readerUsername
        function apply(book: BookWithRelations | null | undefined) {
          if (
            !book?.position ||
            book.readerUsername !== owner ||
            book.position.timestamp > timestamp
          )
            return
          book.position.locator = locator
          book.position.timestamp = timestamp
        }
        const patch = dispatch(
          localApi.util.updateQueryData("getBook", { uuid: bookUuid }, apply),
        )
        await queryFulfilled.then(() => {
          const state = getState() as RootState
          const open = selectBook(state).data
          if (
            open?.position &&
            open.readerUsername === owner &&
            open.position.timestamp > timestamp
          )
            return
          const books = localApi.endpoints.listBooks.select()(state).data
          const index = books?.findIndex((row) => row.uuid === bookUuid) ?? -1
          const book = books?.[index]
          // A first position needs the database-generated identity and creation date.
          if (
            (book && book.readerUsername === owner && !book.position) ||
            (open && open.readerUsername === owner && !open.position)
          ) {
            dispatch(localApi.util.invalidateTags(["Books"]))
            return
          }
          if (!books || !book || book.readerUsername !== owner) return
          // Pauses, stops and manual reading still publish the precise checkpoint.
          if (
            state.bookshelf.isPlaying &&
            state.bookshelf.currentlyPlayingBookUuid === bookUuid &&
            !changesListPosition(books, book, locator, timestamp)
          )
            return
          dispatch(
            localApi.util.updateQueryData("listBooks", undefined, (draft) => {
              apply(draft[index])
            }),
          )
        }, patch.undo)
      },
    }),
    createServer: build.mutation<Server, { uuid: UUID; baseUrl: string }>({
      async queryFn({ uuid, baseUrl }) {
        return { data: await createServer({ uuid, baseUrl }) }
      },
      invalidatesTags: ["Servers"],
    }),
    listServers: build.query<Server[], void>({
      async queryFn() {
        return { data: await getServers() }
      },
      providesTags: () => [{ type: "Servers" as const, id: "LIST" }],
    }),
    getServer: build.query<Server, { uuid: UUID }>({
      async queryFn({ uuid }) {
        try {
          return { data: await getServer(uuid) }
        } catch (e) {
          return { error: { error: String(e) } }
        }
      },
      providesTags: (result) =>
        result ? [{ type: "Servers", id: result.uuid }] : [],
    }),
    deleteServer: build.mutation<
      { server: Server; downloadedBooks: UUID[] },
      { uuid: UUID }
    >({
      async queryFn({ uuid }) {
        return { data: await withServerSession(uuid, () => deleteServer(uuid)) }
      },
      invalidatesTags: (_res, _err, { uuid }) => [
        { type: "Servers", id: uuid },
        { type: "Servers", id: "LIST" },
        "Books",
      ],
    }),
    listCollections: build.query<Collection[], void>({
      async queryFn() {
        return { data: await getCollections() }
      },
      providesTags: () => [{ type: "Collections", id: "LIST" }],
    }),
    getCollection: build.query<Collection, { uuid: UUID }>({
      async queryFn({ uuid }) {
        return { data: await getCollection(uuid) }
      },
      providesTags: (result) =>
        result ? [{ type: "Collections", id: result.uuid }] : [],
    }),
    getCreator: build.query<Creator, { uuid: UUID }>({
      async queryFn({ uuid }) {
        return { data: await getCreator(uuid) }
      },
      providesTags: (result) =>
        result ? [{ type: "Creators", id: result.uuid }] : [],
    }),
    getSeries: build.query<Series, { uuid: UUID }>({
      async queryFn({ uuid }) {
        return { data: await getSeries(uuid) }
      },
      providesTags: (result) =>
        result ? [{ type: "Series", id: result.uuid }] : [],
    }),
    getTag: build.query<Tag, { uuid: UUID }>({
      async queryFn({ uuid }) {
        return { data: await getTag(uuid) }
      },
      providesTags: (result) =>
        result ? [{ type: "Tags", id: result.uuid }] : [],
    }),
  }),
})

export const {
  useCancelDownloadMutation,
  useCreateBookmarkMutation,
  useCreateHighlightMutation,
  useCreateServerMutation,
  useDeleteBookMutation,
  useDeleteBookmarksMutation,
  useDeleteHighlightMutation,
  useDeleteServerMutation,
  useDownloadBookMutation,
  useGetBookBookmarksQuery,
  useGetBookHighlightsQuery,
  useGetBookMapsQuery,
  useGetBookPositionsQuery,
  useGetBookQuery,
  useGetBookPreferencesQuery,
  useGetBookXrayQuery,
  useGetCollectionQuery,
  useGetCreatorQuery,
  useGetGlobalPreferencesQuery,
  useLazyGetGlobalPreferencesQuery,
  useGetHighlightQuery,
  useGetServerAccessTokenQuery,
  useGetServerQuery,
  useGetSeriesQuery,
  useGetTagQuery,
  useListBooksQuery,
  useListCollectionsQuery,
  useListStatusesQuery,
  useListServersQuery,
  useListShelvesQuery,
  useSaveAppearanceMutation,
  useUpdateBookPreferenceMutation,
  useUpdateGlobalPreferenceMutation,
  useUpdateHighlightMutation,
  useUpdateStatusMutation,
  useUpdateShortlistMutation,
} = localApi

function compareLocators(a: ReadiumLocator, b: ReadiumLocator) {
  if (a.locations?.totalProgression === undefined) {
    return -1
  }
  if (b.locations?.totalProgression === undefined) {
    return 1
  }
  const totalComp = a.locations.totalProgression - b.locations.totalProgression
  if (totalComp !== 0) {
    return totalComp
  }
  return (a.locations.progression ?? 0) - (b.locations.progression ?? 0)
}
