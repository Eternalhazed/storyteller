import { type Insertable, type Transaction, type Updateable, sql } from "kysely"
import { jsonArrayFrom, jsonObjectFrom } from "kysely/helpers/sqlite"

import {
  type DownloadFormat,
  type DownloadTarget,
} from "@/store/downloadLifecycle"
import { type UUID, randomUUID } from "@/uuid"

import { type NewCreator } from "./creators"
import { db } from "./db"
import { visibleBookUsername } from "./accounts"
import { type NewPosition } from "./positions"
import { type DB } from "./schema"
import { type NewSeries } from "./series"
import { type NewTag } from "./tags"

export type NewBook = Insertable<DB["book"]>
export type NewBookToStatus = Insertable<DB["bookToStatus"]>
export type NewEbook = Omit<
  Insertable<DB["ebook"]>,
  "manifest" | "positions"
> & { positions?: string; manifest?: string }
export type NewAudiobook = Omit<Insertable<DB["audiobook"]>, "manifest"> & {
  manifest?: string
}
export type NewReadaloud = Omit<
  Insertable<DB["readaloud"]>,
  "audioManifest" | "epubManifest" | "positions"
> & { audioManifest?: string; epubManifest?: string; positions?: string }

export type NewBookToCreator = Insertable<DB["bookToCreator"]>
export type NewBookToSeries = Insertable<DB["bookToSeries"]>
export type NewBookToCollection = Insertable<DB["bookToCollection"]>
export type NewBookToTag = Insertable<DB["bookToTag"]>

export type BookWithRelations = Awaited<ReturnType<typeof getBooks>>[number]
export type EbookUpdate = Updateable<DB["ebook"]>
export type AudiobookUpdate = Updateable<DB["audiobook"]>
export type ReadaloudUpdate = Updateable<DB["readaloud"]>

export type BookUpdate = Updateable<DB["book"]>

// A local import supplies names and freshly generated IDs, not server IDs.
// Reuse the first local identity for each name, including on older devices
// that hold more than one identity for that name.
async function localMetadata<T extends { uuid: UUID; name: string }>(
  trx: Transaction<DB>,
  table: "creator" | "series" | "tag",
  entries: readonly T[],
) {
  const byName = new Map(entries.map((entry) => [entry.name, entry]))
  const known = await trx
    .selectFrom(table)
    .select(["uuid", "name"])
    .where("serverUuid", "is", null)
    .where("name", "in", Array.from(byName.keys()))
    .orderBy(sql`rowid`)
    .execute()
  const newEntries = new Map(byName)
  for (const { uuid, name } of known) {
    const entry = newEntries.get(name)
    if (!entry) continue
    byName.set(name, { ...entry, uuid })
    newEntries.delete(name)
  }
  return {
    items: Array.from(byName.values()),
    fresh: Array.from(newEntries.values()),
  }
}

export async function createBook(
  book: NewBook,
  relations?: {
    status?: UUID
    readaloud?: Omit<NewReadaloud, "bookUuid">
    ebook?: Omit<NewEbook, "bookUuid">
    creators?: (NewCreator &
      Omit<NewBookToCreator, "bookUuid" | "creatorUuid">)[]
    series?: (NewSeries & Omit<NewBookToSeries, "bookUuid" | "seriesUuid">)[]
    tags?: NewTag[]
    position?: Omit<NewPosition, "bookUuid">
  },
) {
  await db.transaction().execute(async (trx) => {
    await trx.insertInto("book").values(book).execute()

    if (relations?.status) {
      await trx
        .insertInto("bookToStatus")
        .values({
          uuid: randomUUID(),
          bookUuid: book.uuid,
          statusUuid: relations.status,
        })
        .execute()
    }

    if (relations?.readaloud) {
      await trx
        .insertInto("readaloud")
        .values({
          ...(relations.readaloud as unknown as Insertable<DB["readaloud"]>),
          bookUuid: book.uuid,
        })
        .execute()
    }

    if (relations?.ebook) {
      await trx
        .insertInto("ebook")
        .values({
          ...(relations.ebook as unknown as Insertable<DB["ebook"]>),
          bookUuid: book.uuid,
        })
        .execute()
    }

    if (relations?.creators?.length) {
      const { items, fresh } = await localMetadata(
        trx,
        "creator",
        relations.creators,
      )
      if (fresh.length)
        await trx
          .insertInto("creator")
          .values(
            fresh.map(({ uuid, name, fileAs }) => ({ uuid, name, fileAs })),
          )
          .execute()
      const ids = new Map(items.map(({ name, uuid }) => [name, uuid]))
      const contributors = new Map(
        relations.creators.map(({ name, role }) => {
          const creatorUuid = ids.get(name)!
          return [
            `${creatorUuid}:${role ?? "aut"}`,
            { creatorUuid, role: role ?? "aut" },
          ] as const
        }),
      )
      await trx
        .insertInto("bookToCreator")
        .values(
          Array.from(contributors.values(), ({ creatorUuid, role }) => ({
            uuid: randomUUID(),
            bookUuid: book.uuid,
            creatorUuid,
            role,
          })),
        )
        .execute()
    }

    if (relations?.series?.length) {
      const { items, fresh } = await localMetadata(
        trx,
        "series",
        relations.series,
      )
      if (fresh.length)
        await trx
          .insertInto("series")
          .values(fresh.map(({ uuid, name }) => ({ uuid, name })))
          .execute()
      await trx
        .insertInto("bookToSeries")
        .values(
          items.map(({ uuid, position }, index) => ({
            uuid: randomUUID(),
            bookUuid: book.uuid,
            seriesUuid: uuid,
            featured: index === 0 ? ("true" as const) : ("false" as const),
            position,
          })),
        )
        .execute()
    }

    if (relations?.tags?.length) {
      const { items, fresh } = await localMetadata(trx, "tag", relations.tags)
      if (fresh.length) await trx.insertInto("tag").values(fresh).execute()
      await trx
        .insertInto("bookToTag")
        .values(
          items.map(({ uuid }) => ({
            uuid: randomUUID(),
            bookUuid: book.uuid,
            tagUuid: uuid,
          })),
        )
        .execute()
    }

    if (relations?.position) {
      await trx
        .insertInto("position")
        .values({
          ...(relations.position as unknown as Insertable<DB["position"]>),
          bookUuid: book.uuid,
        })
        .execute()
    }
  })

  return await getBook(book.uuid)
}

function audioDuration(
  column: "audiobook.manifest" | "readaloud.audioManifest",
) {
  const manifest = sql.ref(column)
  return sql<number | null>`coalesce(
    nullif(json_extract(${manifest}, '$.metadata.duration'), 0),
    (select nullif(sum(json_extract(value, '$.duration')), 0)
     from json_each(${manifest}, '$.readingOrder'))
  )`.as("duration")
}

export function bookQuery(options?: { withManifests?: boolean }) {
  return db
    .selectFrom("book")
    .innerJoin("visibleBook", "visibleBook.uuid", "book.uuid")
    .select([
      "book.alignedAt",
      "book.alignedByStorytellerVersion",
      "book.alignedWith",
      "book.createdAt",
      "book.description",
      "book.id",
      "book.language",
      "book.publicationDate",
      "book.listenerRating",
      "book.rating",
      "book.subtitle",
      "book.suffix",
      "book.title",
      "book.serverUuid",
      "book.ebookCoverUrl",
      "book.audiobookCoverUrl",
      "book.textCoverSha256",
      "book.audioCoverSha256",
      "book.serverUpdatedAt",
      "book.uuid",
      "visibleBook.username as readerUsername",
    ])
    .select((eb) => [
      eb
        .selectFrom("accountBook")
        .select("userBookRating")
        .whereRef("accountBook.bookUuid", "=", "book.uuid")
        .whereRef("accountBook.serverUuid", "=", "book.serverUuid")
        .whereRef("accountBook.username", "=", "visibleBook.username")
        .as("userBookRating"),
      jsonArrayFrom(
        eb
          .selectFrom("creator")
          .distinct()
          .innerJoin(
            "bookToCreator",
            "bookToCreator.creatorUuid",
            "creator.uuid",
          )
          .select([
            "creator.uuid",
            "creator.name",
            "creator.fileAs",
            "creator.createdAt",
          ])
          .whereRef("bookToCreator.bookUuid", "=", "book.uuid")
          .where("bookToCreator.role", "=", "aut"),
      ).as("authors"),
      jsonArrayFrom(
        eb
          .selectFrom("creator")
          .distinct()
          .innerJoin(
            "bookToCreator",
            "bookToCreator.creatorUuid",
            "creator.uuid",
          )
          .select([
            "creator.uuid",
            "creator.name",
            "creator.fileAs",
            "creator.createdAt",
          ])
          .whereRef("bookToCreator.bookUuid", "=", "book.uuid")
          .where("bookToCreator.role", "=", "nrt"),
      ).as("narrators"),
      jsonArrayFrom(
        eb
          .selectFrom("creator")
          .distinct()
          .innerJoin(
            "bookToCreator",
            "bookToCreator.creatorUuid",
            "creator.uuid",
          )
          .select([
            "creator.uuid",
            "creator.name",
            "creator.fileAs",
            "bookToCreator.role",
            "creator.createdAt",
          ])
          .whereRef("bookToCreator.bookUuid", "=", "book.uuid")
          .where("bookToCreator.role", "!=", "nrt")
          .where("bookToCreator.role", "!=", "aut"),
      ).as("creators"),
      jsonArrayFrom(
        eb
          .selectFrom("series")
          .distinct()
          .innerJoin("bookToSeries", "bookToSeries.seriesUuid", "series.uuid")
          .select([
            "series.uuid",
            "series.name",
            "bookToSeries.featured",
            "bookToSeries.position",
            "series.createdAt",
          ])
          .whereRef("bookToSeries.bookUuid", "=", "book.uuid"),
      ).as("series"),
      jsonArrayFrom(
        eb
          .selectFrom("tag")
          .distinct()
          .innerJoin("bookToTag", "bookToTag.tagUuid", "tag.uuid")
          .select(["tag.uuid", "tag.name", "tag.createdAt"])
          .whereRef("bookToTag.bookUuid", "=", "book.uuid"),
      ).as("tags"),
      jsonArrayFrom(
        eb
          .selectFrom("collection")
          .distinct()
          .innerJoin(
            "bookToCollection",
            "bookToCollection.collectionUuid",
            "collection.uuid",
          )
          .select([
            "collection.uuid",
            "collection.name",
            "collection.description",
            "collection.public",
            "collection.createdAt",
          ])
          .whereRef("bookToCollection.username", "=", "visibleBook.username")
          .whereRef("bookToCollection.bookUuid", "=", "book.uuid"),
      ).as("collections"),
      jsonObjectFrom(
        eb
          .selectFrom("status")
          .select(["status.uuid", "status.name", "status.createdAt"])
          .innerJoin("bookToStatus", "bookToStatus.statusUuid", "status.uuid")
          .select(["bookToStatus.dirty"])
          .whereRef("bookToStatus.username", "=", "visibleBook.username")
          .whereRef("bookToStatus.bookUuid", "=", "book.uuid"),
      ).as("status"),
      jsonObjectFrom(
        eb
          .selectFrom("position")
          .select([
            "position.uuid",
            "position.locator",
            "position.timestamp",
            "position.createdAt",
          ])
          .whereRef("position.username", "=", "visibleBook.username")
          .whereRef("book.uuid", "=", "position.bookUuid"),
      ).as("position"),
      jsonObjectFrom(
        eb
          .selectFrom("ebook")
          .select([
            "ebook.uuid",
            "ebook.downloadStatus",
            "ebook.downloadProgress",
            sql.lit<"ebook">("ebook").as("format"),
            "ebook.createdAt",
          ])
          .$if(!!options?.withManifests, (eb) => eb.select(["ebook.manifest"]))
          .whereRef("ebook.bookUuid", "=", "book.uuid"),
      ).as("ebook"),
      jsonObjectFrom(
        eb
          .selectFrom("audiobook")
          .select([
            "audiobook.uuid",

            "audiobook.downloadStatus",
            "audiobook.downloadProgress",
            sql.lit<"audiobook">("audiobook").as("format"),
            audioDuration("audiobook.manifest"),
            "audiobook.createdAt",
          ])
          .$if(!!options?.withManifests, (eb) =>
            eb.select(["audiobook.manifest"]),
          )
          .whereRef("audiobook.bookUuid", "=", "book.uuid"),
      ).as("audiobook"),
      jsonObjectFrom(
        eb
          .selectFrom("readaloud")
          .select([
            "readaloud.uuid",
            "readaloud.downloadStatus",
            "readaloud.downloadProgress",
            "readaloud.status",
            sql.lit<"readaloud">("readaloud").as("format"),
            audioDuration("readaloud.audioManifest"),
            "readaloud.createdAt",
          ])
          .$if(!!options?.withManifests, (eb) =>
            eb.select(["readaloud.epubManifest", "readaloud.audioManifest"]),
          )
          .whereRef("readaloud.bookUuid", "=", "book.uuid"),
      ).as("readaloud"),
    ])
}

export async function getBooks() {
  return await bookQuery().execute()
}

export async function getBook(uuid: UUID) {
  return (
    (await bookQuery({ withManifests: true })
      .where("book.uuid", "=", uuid)
      .executeTakeFirst()) ?? null
  )
}

export async function getVisibleBookReader(bookUuid: UUID) {
  const match = await visibleBookUsername(bookUuid).executeTakeFirst()
  return match?.username
}

export async function getOverlayClipsForBook(bookUuid: UUID) {
  const result = await db
    .selectFrom("readaloud")
    .select("clips")
    .where("bookUuid", "=", bookUuid)
    .executeTakeFirst()

  return result?.clips ?? null
}

export async function getPositionsForBook(
  bookUuid: UUID,
  format: "ebook" | "readaloud",
) {
  const result = await db
    .selectFrom(format)
    .select("positions")
    .where("bookUuid", "=", bookUuid)
    .executeTakeFirst()

  return result?.positions ?? null
}

export async function updateBookStatus(uuid: UUID, statusUuid: UUID) {
  await db
    .updateTable("bookToStatus")
    .set({ statusUuid, dirty: "true" })
    .where("bookUuid", "=", uuid)
    .where("username", "=", visibleBookUsername(uuid))
    .execute()
}

export async function deleteBook(uuid: UUID) {
  await db.deleteFrom("book").where("uuid", "=", uuid).execute()
}

export async function getBookCoverShas(uuids: UUID[]) {
  const shaRows = await db
    .selectFrom("book")
    .select(["uuid", "textCoverSha256", "audioCoverSha256", "serverUpdatedAt"])
    .where("uuid", "in", uuids)
    .execute()

  return Object.fromEntries(shaRows.map((row) => [row.uuid, row]))
}

export async function deleteBooksFromServer(
  serverUuid: UUID,
  tr?: Transaction<DB>,
) {
  const callback = async (tr: Transaction<DB>) => {
    const downloaded = await tr
      .selectFrom("book")
      .select("book.uuid")
      .where("book.serverUuid", "=", serverUuid)
      .leftJoin("audiobook", "book.uuid", "audiobook.bookUuid")
      .leftJoin("ebook", "book.uuid", "ebook.bookUuid")
      .leftJoin("readaloud", "book.uuid", "readaloud.bookUuid")
      .where((eb) =>
        eb.or([
          eb("audiobook.downloadStatus", "=", "DOWNLOADED"),
          eb("ebook.downloadStatus", "=", "DOWNLOADED"),
          eb("readaloud.downloadStatus", "=", "DOWNLOADED"),
        ]),
      )
      .execute()

    // Only this server's books: local imports and books from other servers
    // must survive signing out of this one.
    await tr
      .deleteFrom("book")
      .where("serverUuid", "=", serverUuid)
      .where((eb) =>
        eb(
          "uuid",
          "not in",
          downloaded.map(({ uuid }) => uuid),
        ),
      )
      .execute()

    // Detached books are shared device books. Keep the active account's
    // annotations and progress available without exposing inactive accounts'.
    const server = await tr
      .selectFrom("server")
      .select("username")
      .where("uuid", "=", serverUuid)
      .executeTakeFirstOrThrow()
    if (server.username) {
      const books = tr
        .selectFrom("book")
        .select("uuid")
        .where("serverUuid", "=", serverUuid)
      for (const table of [
        "bookmark",
        "highlight",
        "position",
        "bookToStatus",
      ] as const) {
        await tr
          .updateTable(table)
          .set({ username: "" })
          .where("username", "=", server.username)
          .where("bookUuid", "in", books)
          .execute()
      }
    }

    await tr
      .updateTable("book")
      .set({ serverUuid: null })
      .where(
        "uuid",
        "in",
        downloaded.map(({ uuid }) => uuid),
      )
      .execute()

    return downloaded.map(({ uuid }) => uuid)
  }

  if (tr) {
    return await callback(tr)
  }

  return await db.transaction().execute(callback)
}

const pendingDownloadStatuses = ["QUEUED", "DOWNLOADING", "PAUSED"] as const

export async function getNextQueuedDownload(
  skipped: readonly DownloadTarget[],
) {
  function queued(format: DownloadFormat) {
    const excluded = skipped.filter((target) => target.format === format)
    return db
      .selectFrom(format)
      .select([
        "bookUuid",
        "downloadQueuePosition",
        sql.lit(format).as("format"),
      ])
      .where("downloadStatus", "in", pendingDownloadStatuses)
      .$if(excluded.length > 0, (query) =>
        query.where(
          "bookUuid",
          "not in",
          excluded.map(({ bookUuid }) => bookUuid as UUID),
        ),
      )
  }

  return await db
    .selectFrom(
      queued("audiobook")
        .unionAll(queued("ebook"))
        .unionAll(queued("readaloud"))
        .as("queue"),
    )
    .innerJoin("visibleBook", "visibleBook.uuid", "queue.bookUuid")
    .innerJoin("book", "book.uuid", "queue.bookUuid")
    .where("book.serverUuid", "is not", null)
    .select(["queue.bookUuid", "queue.format"])
    .orderBy("queue.downloadQueuePosition", "asc")
    .executeTakeFirst()
}

export async function addBookToDownloadQueue(
  bookUuid: UUID,
  format: "ebook" | "audiobook" | "readaloud",
) {
  await db.transaction().execute(async (tr) => {
    const existing = await tr
      .selectFrom(format)
      .select("downloadStatus")
      .where("bookUuid", "=", bookUuid)
      .executeTakeFirst()
    if (
      !existing ||
      ["DOWNLOADED", "DOWNLOADING", "QUEUED", "PAUSED"].includes(
        existing.downloadStatus,
      )
    )
      return

    const lastInQueue = await tr
      .selectFrom("audiobook")
      .select(["uuid", "downloadQueuePosition"])
      .union(tr.selectFrom("ebook").select(["uuid", "downloadQueuePosition"]))
      .union(
        tr.selectFrom("readaloud").select(["uuid", "downloadQueuePosition"]),
      )
      .orderBy("downloadQueuePosition", "desc")
      .limit(1)
      .executeTakeFirst()

    await tr
      .updateTable(format)
      .set({
        downloadStatus: "QUEUED",
        downloadQueuePosition: (lastInQueue?.downloadQueuePosition ?? 0) + 1,
      })
      .where("bookUuid", "=", bookUuid)
      .where("bookUuid", "in", tr.selectFrom("visibleBook").select("uuid"))
      .execute()
  })
}

export async function removeBookDownloads(
  bookUuid: UUID,
  format?: "ebook" | "readaloud" | "audiobook",
) {
  await db.transaction().execute(async (tr) => {
    if (!format || format === "audiobook") {
      await tr
        .updateTable("audiobook")
        .set({ downloadStatus: "NONE", downloadProgress: 0, manifest: null })
        .where("bookUuid", "=", bookUuid)
        .execute()
    }
    if (!format || format === "ebook") {
      await tr
        .updateTable("ebook")
        .set({
          downloadStatus: "NONE",
          downloadProgress: 0,
          manifest: null,
          positions: null,
        })
        .where("bookUuid", "=", bookUuid)
        .execute()
    }
    if (!format || format === "readaloud") {
      await tr
        .updateTable("readaloud")
        .set({
          downloadStatus: "NONE",
          downloadProgress: 0,
          audioManifest: null,
          epubManifest: null,
          positions: null,
          clips: null,
        })
        .where("bookUuid", "=", bookUuid)
        .execute()
    }
  })
}

export async function updateBook(uuid: UUID, update: BookUpdate) {
  await db.transaction().execute(async (tr) => {
    await tr.updateTable("book").set(update).where("uuid", "=", uuid).execute()
  })
}
