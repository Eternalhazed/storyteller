import { randomUUID } from "node:crypto"
import * as fs from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { configureStore } from "@reduxjs/toolkit"
import {
  CamelCasePlugin,
  Kysely,
  ParseJSONResultsPlugin,
  SqliteDialect,
  sql,
} from "kysely"
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest"

import type { BookWithRelations as ServerBook } from "@storyteller/web/src/database/books"

import {
  activateReaderAccount,
  getLastListBooksResponse,
  setAccountBookRating,
} from "@/database/accounts"
import {
  createBookmark,
  deleteBookmarks,
  getBookBookmarks,
} from "@/database/bookmarks"
import {
  createBook,
  getBook,
  getBooks,
  getNextQueuedDownload,
  updateBookStatus,
} from "@/database/books"
import { getCollections } from "@/database/collections"
import {
  createHighlight,
  deleteHighlight,
  getBookHighlights,
  getHighlight,
} from "@/database/highlights"
import {
  getBookPosition,
  getDownloadedPositions,
  updateBookPosition,
} from "@/database/positions"
import type { DB } from "@/database/schema"
import { deleteServer } from "@/database/servers"
import { listSeriesSummaries, storeSeriesSummaries } from "@/database/series"
import { changeShortlist, getShelves } from "@/database/shelves"
import { getDirtyStatuses, getStatusByName } from "@/database/statuses"
import { migrations } from "@/migrations/migrations"
import type { UUID } from "@/uuid"

import { localApi } from "./localApi"
import { getLocalBookExtractedUrl } from "./persistence/files"
import { persistServerCatalog } from "./persistence/serverCatalog"
import { bookshelfSlice } from "./slices/bookshelfSlice"

const fixture = vi.hoisted(() => ({
  db: undefined as unknown as Kysely<DB>,
  sqlite: undefined as unknown as DatabaseSync,
  refresh: undefined as (() => void) | undefined,
  directory: "",
}))
vi.mock("@/database/db", () => ({
  get db() {
    return fixture.db
  },
  rawDb: {
    reactiveExecute(params: {
      query: string
      arguments: unknown[]
      callback: (result: { rows: unknown[] }) => void
    }) {
      const statement = fixture.sqlite.prepare(params.query)
      fixture.refresh = () =>
        params.callback({
          rows: statement.all(...sqliteParams(params.arguments)),
        })
      return () => {
        fixture.refresh = undefined
      }
    },
  },
}))
vi.mock("@/uuid", () => ({ randomUUID: () => randomUUID() }))
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null },
}))
vi.mock("react-native", () => ({ Platform: { OS: "android" } }))
vi.mock("expo-device", () => ({ brand: null }))
vi.mock("expo-image", () => ({ Image: { prefetch: async () => true } }))
vi.mock("expo-secure-store", () => ({ getItemAsync: async () => "test-token" }))
vi.mock("./serverApi", () => ({
  getCoverUrl: () => "https://books.example/cover",
}))
vi.mock("@/legacy/persistence/books", () => ({ readBookIds: async () => [] }))
vi.mock("@/legacy/persistence/files", () => ({}))
vi.mock("@/legacy/persistence/preferences", () => ({
  readGlobalPreferences: async () => null,
}))
vi.mock("@/modules/readium", () => ({}))
vi.mock("@/logger", () => ({ logger: { debug() {} } }))
vi.mock("./persistence/fonts", () => ({
  listCustomFontUrls: async () => [],
  parseCustomFont: () => undefined,
}))
vi.mock("expo-file-system/legacy", () => ({
  get documentDirectory() {
    return `${fixture.directory}/`
  },
  deleteAsync(path: string) {
    return fs.promises.rm(path, { recursive: true, force: true })
  },
}))
vi.mock("expo-file-system", () => {
  class Directory {
    constructor(private path: string) {}
    get exists() {
      return fs.existsSync(this.path)
    }
    get parentDirectory() {
      return new Directory(dirname(this.path))
    }
    list() {
      return fs.readdirSync(this.path)
    }
    delete() {
      fs.rmdirSync(this.path)
    }
  }
  class File {
    constructor(private path: string) {}
    get parentDirectory() {
      return new Directory(dirname(this.path))
    }
  }
  return { Directory, File }
})

const id = (suffix: number): UUID =>
  `00000000-0000-0000-0000-${String(suffix).padStart(12, "0")}`
const david = { serverUuid: id(1), username: "David" }
const ashley = { ...david, username: "Ashley" }
const privateBook = id(2)
const sharedBook = id(3)
const localBook = id(4)
const orphanBook = id(5)
const marker = id(6)
const highlight = id(7)
const localMarker = id(8)
const date = "2026-01-01 00:00:00"
const scope = "1795000000002_scope_reader_accounts"
const seriesSummaries = "1795000000003_add_series_summaries"
const audibleRatingMigration = "1795000000004_add_audible_rating"
const readerRatingMigration = "1795000000005_add_reader_rating"
const locator = (href: string) =>
  JSON.stringify({
    href,
    type: "application/xhtml+xml",
    locations: { progression: 0.3 },
  })

function sqliteParams(parameters: readonly unknown[]) {
  return parameters.map((value) =>
    typeof value === "boolean" ? Number(value) : (value as SQLInputValue),
  )
}

function migrateReaderAccounts(includeRatings = true) {
  return fixture.db.transaction().execute(async (tr) => {
    await migrations[scope].up(tr as unknown as Kysely<unknown>)
    await migrations[seriesSummaries].up(tr as unknown as Kysely<unknown>)
    await migrations[audibleRatingMigration].up(
      tr as unknown as Kysely<unknown>,
    )
    if (includeRatings) {
      await migrations[readerRatingMigration].up(
        tr as unknown as Kysely<unknown>,
      )
    }
  })
}

beforeEach(async () => {
  vi.stubGlobal("__DEV__", false)
  const sqlite = new DatabaseSync(":memory:")
  fixture.sqlite = sqlite
  fixture.directory = fs.mkdtempSync(join(tmpdir(), "storyteller-accounts-"))
  fixture.db = new Kysely<DB>({
    dialect: new SqliteDialect({
      database: {
        close: () => sqlite.close(),
        prepare(query) {
          const stmt = sqlite.prepare(query)
          return {
            reader: stmt.columns().length > 0,
            all: (parameters) => stmt.all(...sqliteParams(parameters)),
            run: (parameters) => stmt.run(...sqliteParams(parameters)),
            iterate: (parameters) => stmt.iterate(...sqliteParams(parameters)),
          }
        },
      },
    }),
    plugins: [
      new CamelCasePlugin(),
      new ParseJSONResultsPlugin({ objectStrategy: "create" }),
    ],
  })
  for (const [name, migration] of Object.entries(migrations)) {
    if (name < scope) await migration.up(fixture.db as never)
  }
  await sql`INSERT INTO server(uuid, base_url, username) VALUES (${david.serverUuid}, 'https://books.example', 'David')`.execute(
    fixture.db,
  )
  await sql`INSERT INTO book (uuid, title) VALUES (${localBook}, 'Device book')`.execute(
    fixture.db,
  )
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await fixture.db.destroy()
  fs.rmSync(fixture.directory, { recursive: true, force: true })
})

test("local imports share a single author, series and tag without adopting server identities", async () => {
  await migrateReaderAccounts()
  await sql`INSERT INTO creator (uuid, name, file_as, server_uuid) VALUES (${id(800)}, 'River', 'River', ${david.serverUuid})`.execute(
    fixture.db,
  )
  const add = (number: number) =>
    createBook(
      { uuid: id(810 + number), title: `Part ${number}` },
      {
        creators: [
          {
            uuid: id(820 + number),
            name: "River",
            fileAs: "River",
            role: "aut",
          },
        ],
        series: [{ uuid: id(830 + number), name: "Voyage", position: number }],
        tags: [{ uuid: id(840 + number), name: "Travel" }],
      },
    )
  const first = await add(1)
  const next = await add(2)
  expect(first?.authors.map((author) => author.uuid)).toEqual([id(821)])
  expect(next?.authors).toEqual(first?.authors)
  expect(next?.series).toMatchObject([
    { uuid: id(831), position: 2, featured: "true" },
  ])
  expect(next?.tags.map((tag) => tag.uuid)).toEqual([id(841)])
  // Older devices linked all copies of the same name. Keep the local author
  // and both roles, and never remove a relationship on a server book.
  await sql`INSERT INTO creator(uuid,name,file_as) VALUES (${id(855)},'River','River')`.execute(
    fixture.db,
  )
  await sql`INSERT INTO book(uuid,title,server_uuid) VALUES (${id(859)},'Catalog',${david.serverUuid})`.execute(
    fixture.db,
  )
  await sql`INSERT INTO book_to_creator(uuid,book_uuid,creator_uuid,role) VALUES
    (${id(852)},${id(812)},${id(800)},'aut'),
    (${id(853)},${id(812)},${id(855)},'aut'),
    (${id(854)},${id(812)},${id(821)},'nrt'),
    (${id(860)},${id(859)},${id(800)},'aut')`.execute(fixture.db)
  await migrations["1795000000006_local_import_links"].up(
    fixture.db as unknown as Kysely<unknown>,
  )
  const repaired = await getBook(id(812))
  expect(repaired?.authors).toEqual(first?.authors)
  expect(repaired?.narrators).toEqual(first?.authors)
  expect(
    await fixture.db
      .selectFrom("bookToCreator")
      .where("bookUuid", "=", id(859))
      .select("creatorUuid")
      .execute(),
  ).toEqual([{ creatorUuid: id(800) }])
})

function book(
  uuid: UUID,
  collection?: { uuid: UUID; name: string },
): ServerBook {
  return {
    uuid,
    title: uuid,
    id: null,
    subtitle: null,
    description: null,
    publicationDate: null,
    listenerRating: null,
    rating: null,
    language: null,
    alignedAt: null,
    alignedByStorytellerVersion: null,
    alignedWith: null,
    createdAt: date,
    updatedAt: date,
    status: null,
    position: null,
    authors: [],
    narrators: [],
    creators: [],
    series: [],
    tags: [],
    collections: collection
      ? [
          {
            ...collection,
            description: null,
            public: false,
            createdAt: date,
            updatedAt: date,
          },
        ]
      : [],
    ebook: null,
    audiobook: null,
    readaloud: null,
  } as unknown as ServerBook
}

async function sync(account: typeof david, books: ServerBook[]) {
  await persistServerCatalog(account, books)
}

const titles = async () => (await getBooks()).map(({ uuid }) => uuid).sort()

async function expectPersonalState(bookUuid: UUID, href: string) {
  expect(
    (await getBookBookmarks(bookUuid)).map((bookmark) => bookmark.uuid),
  ).toEqual([marker])
  expect((await getBookHighlights(bookUuid)).map((row) => row.uuid)).toEqual([
    highlight,
  ])
  expect((await getBookPosition(bookUuid))?.locator.href).toBe(href)
  expect((await getBook(bookUuid))?.position?.locator.href).toBe(href)
}

test("download ordering ignores a hidden queue head and reconsiders it for the owning reader", async () => {
  await migrateReaderAccounts()
  await sync(david, [book(privateBook), book(sharedBook)])
  await activateReaderAccount(ashley)
  await sync(ashley, [book(sharedBook)])
  await sql`INSERT INTO ebook (uuid, book_uuid, download_status, download_queue_position)
    VALUES (${id(51)}, ${privateBook}, 'DOWNLOADING', 1),
           (${id(52)}, ${sharedBook}, 'QUEUED', 2)`.execute(fixture.db)
  const shared = { bookUuid: sharedBook, format: "ebook" } as const
  expect(await getNextQueuedDownload([])).toEqual(shared)
  expect(await getNextQueuedDownload([shared])).toBeUndefined()

  await activateReaderAccount(david)
  expect(await getNextQueuedDownload([])).toEqual({
    bookUuid: privateBook,
    format: "ebook",
  })
})

async function cachedLibrary() {
  const store = configureStore({
    reducer: { localApi: localApi.reducer, bookshelf: bookshelfSlice.reducer },
    middleware: (defaults) => defaults().concat(localApi.middleware),
  })
  onTestFinished(() => {
    store.dispatch(localApi.util.resetApiState())
  })
  const { listBooks } = localApi.endpoints
  await store.dispatch(listBooks.initiate()).unwrap()
  const select = listBooks.select()
  return { store, books: () => select(store.getState()).data! }
}

test("a reactive write unrelated to any book preserves the library array", async () => {
  await migrateReaderAccounts()
  const { books } = await cachedLibrary()
  const before = books()
  await sql`INSERT INTO creator(uuid,name,file_as) VALUES (${id(55)},'River','River')`.execute(
    fixture.db,
  )
  fixture.refresh!()
  expect(books()).toBe(before)
  await sql`UPDATE book SET title = 'Renamed' WHERE uuid = ${localBook}`.execute(
    fixture.db,
  )
  fixture.refresh!()
  expect(books()[0]?.title).toBe("Renamed")
})

test("a first position appears in the library even before progress rounds to 1%", async () => {
  await migrateReaderAccounts()
  const { store, books } = await cachedLibrary()
  const { getBook, updatePosition } = localApi.endpoints
  const args = { uuid: localBook }
  await store.dispatch(getBook.initiate(args)).unwrap()
  expect(books()[0]?.position).toBeNull()
  const first = {
    href: "opening.xhtml",
    type: "application/xhtml+xml",
    locations: { totalProgression: 0.001 },
  }
  await store
    .dispatch(
      updatePosition.initiate({
        bookUuid: localBook,
        locator: first,
        timestamp: 1,
      }),
    )
    .unwrap()
  await Promise.all(store.dispatch(localApi.util.getRunningQueriesThunk()))
  expect(books()[0]?.position?.locator).toEqual(first)
  expect(getBook.select(args)(store.getState()).data?.position).toEqual(
    books()[0]?.position,
  )
})

test("narration saves every clip but only republishes visible library changes", async () => {
  await migrateReaderAccounts()
  const clip = (totalProgression: number) => ({
    href: "chapter.xhtml",
    type: "application/xhtml+xml",
    locations: { totalProgression },
  })
  await updateBookPosition(localBook, {
    locator: JSON.stringify(clip(0.301)),
    timestamp: 100,
  })
  await createBook(
    { uuid: sharedBook, title: "Other" },
    {
      position: {
        uuid: id(55),
        locator: JSON.stringify(clip(0.308)),
        timestamp: 110,
      },
    },
  )
  const { store, books } = await cachedLibrary()
  const { getBook, updatePosition } = localApi.endpoints
  const args = { uuid: localBook }
  const open = await store.dispatch(getBook.initiate(args)).unwrap()
  store.dispatch(
    bookshelfSlice.actions.playerAttached({
      bookUuid: localBook,
      format: "readaloud",
      tracks: [],
      readerUsername: open!.readerUsername,
    }),
  )
  const save = (timestamp: number, progress: number) =>
    store
      .dispatch(
        updatePosition.initiate(
          { bookUuid: localBook, locator: clip(progress), timestamp },
          { track: false },
        ),
      )
      .unwrap()
  const listed = () => books().find((row) => row.uuid === localBook)?.position

  store.dispatch(bookshelfSlice.actions.isPlayingChanged({ isPlaying: true }))
  const before = books()
  await save(101, 0.302)
  expect(books()).toBe(before)
  const precise = { locator: clip(0.302), timestamp: 101 }
  expect(getBook.select(args)(store.getState()).data?.position).toMatchObject(
    precise,
  )
  expect(await getBookPosition(localBook)).toMatchObject(precise)
  await save(100, 0.1)
  expect(books()).toBe(before)

  await save(111, 0.303) // Moves ahead of Other in Recently opened.
  expect(listed()?.timestamp).toBe(111)
  await save(112, 0.306) // Crosses into 31%.
  expect(listed()?.locator).toEqual(clip(0.306))
  await save(113, 0.309) // Moves ahead of Other in Progress.
  expect(listed()?.locator).toEqual(clip(0.309))
  await save(114, 0)
  await save(115, 0.001) // Started, though both round to 0%.
  expect(listed()?.locator).toEqual(clip(0.001))
  store.dispatch(bookshelfSlice.actions.isPlayingChanged({ isPlaying: false }))
  await save(116, 0.002)
  expect(listed()?.timestamp).toBe(116)
})

test("the local library exposes audio durations without selecting full manifests", async () => {
  await migrateReaderAccounts()
  await sync(david, [book(sharedBook)])
  await sql`INSERT INTO audiobook (uuid, book_uuid, manifest)
    VALUES (${id(51)}, ${sharedBook}, '{"metadata":{"duration":3300},"readingOrder":[{"duration":3000}]}')`.execute(
    fixture.db,
  )
  await sql`INSERT INTO readaloud (uuid, book_uuid, status, audio_manifest)
    VALUES (${id(52)}, ${sharedBook}, 'ALIGNED', '{"readingOrder":[{"duration":2600},{"duration":700}]}')`.execute(
    fixture.db,
  )
  const libraryBook = (await getBooks()).find(
    (book) => book.uuid === sharedBook,
  )
  expect(libraryBook?.audiobook?.duration).toBe(3300)
  expect(libraryBook?.readaloud?.duration).toBe(3300)
  expect(libraryBook?.audiobook?.manifest).toBeUndefined()
})

test("synced Audible ratings survive local reads and clear when an older server omits them", async () => {
  await migrateReaderAccounts()
  const listenerRating = {
    average: 4.58,
    count: 20_371,
    reviews: 810,
    asin: "EXAMPLE",
  }
  await sync(david, [
    { ...book(sharedBook), listenerRating, rating: 3.5 },
    book(privateBook),
  ])

  expect((await getBook(sharedBook))?.listenerRating).toEqual(listenerRating)
  expect((await getBook(sharedBook))?.rating).toBe(3.5)
  expect((await getBook(privateBook))?.listenerRating).toBeNull()
  expect((await getBook(localBook))?.listenerRating).toBeNull()
  expect(
    (await getBooks()).find(({ uuid }) => uuid === sharedBook)?.listenerRating,
  ).toEqual(listenerRating)

  const { listenerRating: _listenerRating, ...olderBook } = book(sharedBook)
  await sync(david, [{ ...olderBook, rating: 4 } as ServerBook])
  expect((await getBook(sharedBook))?.listenerRating).toBeNull()
  expect((await getBook(sharedBook))?.rating).toBe(4)
})

test("synced ratings are private to each reader and can be cleared by the server", async () => {
  await migrateReaderAccounts()
  const firstRating = {
    rating: 4.5,
    review: "Would read again",
    dimensions: null,
  }
  const secondRating = { rating: 0, review: null, dimensions: null }
  const serverBook = book(sharedBook)
  await sync(david, [{ ...serverBook, userBookRating: firstRating }])

  expect((await getBook(sharedBook))?.userBookRating).toEqual({
    rating: 4.5,
    review: "Would read again",
  })
  expect((await getBook(localBook))?.userBookRating).toBeNull()

  await activateReaderAccount(ashley)
  await sync(ashley, [serverBook])
  expect((await getBook(sharedBook))?.userBookRating).toBeNull()
  await sync(ashley, [{ ...serverBook, userBookRating: secondRating }])
  expect(
    (await getBooks()).find(({ uuid }) => uuid === sharedBook)?.userBookRating,
  ).toEqual({ rating: 0, review: null })
  await setAccountBookRating(david, sharedBook, { rating: 3, review: null })
  expect((await getBook(sharedBook))?.userBookRating?.rating).toBe(0)

  await activateReaderAccount(david)
  expect((await getBook(sharedBook))?.userBookRating?.rating).toBe(3)
  await sync(david, [{ ...serverBook, userBookRating: null }])
  expect((await getBook(sharedBook))?.userBookRating).toBeNull()

  await activateReaderAccount(ashley)
  expect((await getBook(sharedBook))?.userBookRating?.rating).toBe(0)
})

test("the rating migration restores cached ratings to their own accounts offline", async () => {
  await migrateReaderAccounts(false)
  await activateReaderAccount(ashley)
  await sql`INSERT INTO book (uuid, server_uuid, title)
    VALUES (${sharedBook}, ${david.serverUuid}, 'Shared book')`.execute(
    fixture.db,
  )
  for (const account of [david, ashley]) {
    await fixture.db
      .insertInto("accountBook")
      .values({ ...account, bookUuid: sharedBook })
      .execute()
    const cachedBook =
      account === david
        ? {
            ...book(sharedBook),
            userBookRating: {
              rating: 4.5,
              review: "Reread this",
              dimensions: null,
            },
          }
        : book(sharedBook)
    await fixture.db
      .updateTable("serverAccount")
      .set({ lastListBooksResponse: JSON.stringify([cachedBook]) })
      .where("serverUuid", "=", account.serverUuid)
      .where("username", "=", account.username)
      .execute()
  }

  await migrations[readerRatingMigration].up(
    fixture.db as unknown as Kysely<unknown>,
  )
  expect((await getBook(sharedBook))?.userBookRating).toBeNull()

  await activateReaderAccount(david)
  expect((await getBook(sharedBook))?.userBookRating).toEqual({
    rating: 4.5,
    review: "Reread this",
  })
})

test("switching accounts hides unreadable books and account state without discarding shared downloads", async () => {
  await migrateReaderAccounts()
  const davidBooks = [
    book(privateBook),
    book(sharedBook, { uuid: id(11), name: "David's collection" }),
  ]
  await sync(david, davidBooks)
  expect(await titles()).toEqual([privateBook, sharedBook, localBook])
  await fixture.db
    .insertInto("readaloud")
    .values({
      bookUuid: sharedBook,
      uuid: id(9),
      status: "ALIGNED",
      downloadStatus: "DOWNLOADED",
    })
    .execute()
  await createBookmark({
    bookUuid: sharedBook,
    uuid: marker,
    locator: locator("david"),
  })
  await createHighlight({
    bookUuid: sharedBook,
    uuid: highlight,
    color: "yellow",
    locator: locator("david"),
  })
  await updateBookPosition(sharedBook, {
    locator: locator("david"),
    timestamp: 200,
  })
  await updateBookPosition(privateBook, {
    locator: locator("private"),
    timestamp: 200,
  })
  await createBookmark({
    bookUuid: localBook,
    uuid: localMarker,
    locator: locator("local"),
  })
  await updateBookStatus(sharedBook, (await getStatusByName("Reading")).uuid)
  await changeShortlist({ ...david, bookUuid: sharedBook, change: "add" })

  await activateReaderAccount(ashley)
  expect(await getLastListBooksResponse(ashley)).toBeNull()
  expect(await persistServerCatalog(david, [])).toBe(false)
  expect(await titles()).toEqual([localBook])
  await sync(ashley, [
    book(sharedBook, { uuid: id(12), name: "Ashley's collection" }),
  ])
  expect(await titles()).toEqual([sharedBook, localBook])
  expect(await getBook(privateBook)).toBeNull()
  expect((await getBook(sharedBook))?.readaloud?.downloadStatus).toBe(
    "DOWNLOADED",
  )
  expect(
    (await getBook(sharedBook))?.collections.map(({ name }) => name),
  ).toEqual(["Ashley's collection"])
  expect((await getCollections()).map(({ name }) => name)).toEqual([
    "Ashley's collection",
  ])
  expect((await getBook(sharedBook))?.status?.name).toBe("To read")
  expect(await getDirtyStatuses()).toEqual([])
  expect(await getShelves()).toEqual([])
  expect(await getDownloadedPositions()).toEqual([])
  expect(await getBookBookmarks(sharedBook)).toEqual([])
  expect(await getBookHighlights(sharedBook)).toEqual([])
  expect(await getHighlight(highlight)).toBeNull()
  expect(await getBookPosition(sharedBook)).toBeUndefined()
  expect((await getBookBookmarks(localBook)).map(({ uuid }) => uuid)).toEqual([
    localMarker,
  ])
  await deleteBookmarks(sharedBook, [marker])
  await deleteHighlight(highlight)
  await updateBookPosition(sharedBook, {
    locator: locator("ashley"),
    timestamp: 100,
  })
  expect(
    (await getDownloadedPositions()).map(({ locator }) => locator.href),
  ).toEqual(["ashley"])

  await activateReaderAccount(david)
  expect(
    (await getLastListBooksResponse(david))?.map(({ uuid }) => uuid),
  ).toEqual([privateBook, sharedBook])
  await sync(david, davidBooks)
  expect(await titles()).toEqual([privateBook, sharedBook, localBook])
  expect((await getBook(sharedBook))?.status?.name).toBe("Reading")
  expect((await getCollections()).map(({ name }) => name)).toEqual([
    "David's collection",
  ])
  expect((await getShelves())[0]?.bookUuids).toEqual([sharedBook])
  expect((await getBook(sharedBook))?.readaloud?.downloadStatus).toBe(
    "DOWNLOADED",
  )
  await expectPersonalState(sharedBook, "david")
  await sync(david, [davidBooks[1]!])
  expect(await getBook(privateBook)).toBeNull()
  expect(
    await fixture.db
      .selectFrom("book")
      .select("uuid")
      .where("uuid", "=", privateBook)
      .executeTakeFirst(),
  ).toEqual({ uuid: privateBook })
})

test("an unannotated download is deleted only after the last account stops listing it", async () => {
  await migrateReaderAccounts()
  await sync(david, [book(orphanBook)])
  await fixture.db
    .insertInto("ebook")
    .values({
      bookUuid: orphanBook,
      uuid: id(10),
      downloadStatus: "DOWNLOADED",
    })
    .execute()
  const file = join(
    getLocalBookExtractedUrl(orphanBook, "ebook"),
    "chapter.xhtml",
  )
  fs.mkdirSync(dirname(file), { recursive: true })
  fs.writeFileSync(file, "a shared download")

  await activateReaderAccount(ashley)
  await sync(ashley, [book(orphanBook)])
  await activateReaderAccount(david)
  await sync(david, [])
  expect(await getBook(orphanBook)).toBeNull()
  expect(fs.readFileSync(file, "utf8")).toBe("a shared download")
  await activateReaderAccount(ashley)
  expect((await getBook(orphanBook))?.ebook?.downloadStatus).toBe("DOWNLOADED")
  await sync(ashley, [])
  expect(await titles()).toEqual([localBook])
  expect(
    await fixture.db
      .selectFrom("book")
      .select("uuid")
      .where("uuid", "=", orphanBook)
      .executeTakeFirst(),
  ).toBeUndefined()
  expect(fs.existsSync(file)).toBe(false)
})

test("the migration gives existing server reading data to its signed-in user and keeps local reading data shared", async () => {
  const db = fixture.db
  await sql`INSERT INTO book (uuid, title, server_uuid) VALUES (${privateBook}, 'Migrated', ${david.serverUuid})`.execute(
    db,
  )
  await sql`UPDATE server SET last_list_books_response = ${JSON.stringify([{ uuid: privateBook }])}`.execute(
    db,
  )
  await sql`INSERT INTO bookmark (uuid, book_uuid, locator) VALUES (${marker}, ${privateBook}, ${locator("old")}), (${localMarker}, ${localBook}, ${locator("local")})`.execute(
    db,
  )
  await sql`INSERT INTO highlight (uuid, book_uuid, locator, color) VALUES (${highlight}, ${privateBook}, ${locator("old")}, 'yellow')`.execute(
    db,
  )
  await sql`INSERT INTO position (uuid, book_uuid, locator, timestamp) VALUES (${id(13)}, ${privateBook}, ${locator("old")}, 10)`.execute(
    db,
  )
  await sql`INSERT INTO book_to_status (uuid, book_uuid, status_uuid, dirty) VALUES (${id(14)}, ${privateBook}, ${(await getStatusByName("Read")).uuid}, 'true')`.execute(
    db,
  )
  await migrateReaderAccounts()
  await expectPersonalState(privateBook, "old")
  expect((await getBook(privateBook))?.status?.name).toBe("Read")
  expect(await getLastListBooksResponse(david)).toBeNull()

  await activateReaderAccount(ashley)
  await sync(ashley, [book(privateBook)])
  expect(await getBookHighlights(privateBook)).toEqual([])
  expect(await getBookPosition(privateBook)).toBeUndefined()
  expect((await getBook(privateBook))?.status?.name).toBe("To read")
  expect((await getBookBookmarks(localBook))[0]?.username).toBe("")
  await activateReaderAccount(david)
  await expectPersonalState(privateBook, "old")
})

test("adding a bookmark reports failure after the current reader loses access", async () => {
  await migrateReaderAccounts()
  await sync(david, [book(privateBook)])
  await activateReaderAccount(ashley)
  await sync(ashley, [])

  await expect(
    createBookmark({
      bookUuid: privateBook,
      uuid: marker,
      locator: locator("hidden"),
    }),
  ).rejects.toThrow(
    "Cannot bookmark a book outside the current reader's library",
  )
})

test("server removal detaches downloads without publishing the inactive reader's annotations", async () => {
  await migrateReaderAccounts()
  await sync(david, [book(privateBook), book(sharedBook)])
  await fixture.db
    .insertInto("ebook")
    .values({
      bookUuid: sharedBook,
      uuid: id(10),
      downloadStatus: "DOWNLOADED",
    })
    .execute()
  await createBookmark({
    bookUuid: sharedBook,
    uuid: marker,
    locator: locator("david"),
  })
  await updateBookPosition(sharedBook, {
    locator: locator("david"),
    timestamp: 200,
  })

  await activateReaderAccount(ashley)
  await sync(ashley, [book(sharedBook)])
  await createBookmark({
    bookUuid: sharedBook,
    uuid: localMarker,
    locator: locator("ashley"),
  })
  await updateBookPosition(sharedBook, {
    locator: locator("ashley"),
    timestamp: 100,
  })

  expect((await deleteServer(david.serverUuid)).downloadedBooks).toEqual([
    sharedBook,
  ])
  expect(await titles()).toEqual([sharedBook, localBook])
  expect((await getBook(sharedBook))?.serverUuid).toBeNull()
  expect((await getBook(sharedBook))?.ebook?.downloadStatus).toBe("DOWNLOADED")
  expect((await getBookPosition(sharedBook))?.locator.href).toBe("ashley")
  expect((await getBookBookmarks(sharedBook)).map(({ uuid }) => uuid)).toEqual([
    localMarker,
  ])
})

test("series copy maps survive account switches but are never read by another account", async () => {
  await migrateReaderAccounts()
  const first = { serverUuid: id(1), username: "reader-a" }
  const second = { serverUuid: first.serverUuid, username: "reader-b" }
  const summary = {
    uuid: id(20),
    status: "found" as const,
    checkedAt: "2027-10-10T00:00:00.000Z",
    books: [],
    copies: { [id(21)]: 4 },
  }
  await activateReaderAccount(first)
  await storeSeriesSummaries(first, [summary])
  expect(await listSeriesSummaries()).toEqual([
    { serverUuid: first.serverUuid, seriesSummaries: [summary] },
  ])
  await activateReaderAccount(second)
  expect(await listSeriesSummaries()).toEqual([])
  await storeSeriesSummaries(second, [{ ...summary, copies: { [id(22)]: 1 } }])
  await activateReaderAccount(first)
  expect(await listSeriesSummaries()).toEqual([
    { serverUuid: first.serverUuid, seriesSummaries: [summary] },
  ])
  await storeSeriesSummaries(first, [])
  expect(await listSeriesSummaries()).toEqual([
    { serverUuid: first.serverUuid, seriesSummaries: [] },
  ])
})
