import { type Insertable, sql } from "kysely"

import { type BookWithRelations as ServerBook } from "@storyteller/web/src/database/books"

import { type UUID, randomUUID } from "@/uuid"

import {
  type NewAudiobook,
  type NewBook,
  type NewBookToCollection,
  type NewBookToCreator,
  type NewBookToSeries,
  type NewBookToStatus,
  type NewBookToTag,
  type NewEbook,
  type NewReadaloud,
} from "./books"
import { type ReaderAccount } from "./accounts"
import { type CollectionUpdate, type NewCollection } from "./collections"
import { type NewCreator } from "./creators"
import { db } from "./db"
import { type NewPosition } from "./positions"
import { type DB } from "./schema"
import { type NewSeries } from "./series"
import { type NewTag } from "./tags"

export async function upsertServerBooks(
  serverBooks: ServerBook[],
  { serverUuid, username }: ReaderAccount,
) {
  if (!serverBooks.length) return

  await db.transaction().execute(async (tr) => {
    const existingCreators = await tr
      .selectFrom("creator")
      .select(["uuid", "name"])
      .where("serverUuid", "=", serverUuid)
      .execute()

    const existingCreatorMap = new Map(
      existingCreators.map((c) => [c.name, c.uuid]),
    )

    const existingSeries = await tr
      .selectFrom("series")
      .select(["uuid", "name"])
      .where("serverUuid", "=", serverUuid)
      .execute()

    const existingSeriesMap = new Map(
      existingSeries.map((s) => [s.name, s.uuid]),
    )

    const existingCollections = await tr
      .selectFrom("collection")
      .select(["uuid", "name"])
      .where("serverUuid", "=", serverUuid)
      .execute()

    const existingCollectionMap = new Map(
      existingCollections.map((c) => [c.name, c.uuid]),
    )

    const existingTags = await tr
      .selectFrom("tag")
      .select(["uuid", "name"])
      .where("serverUuid", "=", serverUuid)
      .execute()

    const existingTagMap = new Map(existingTags.map((t) => [t.name, t.uuid]))

    const statuses = await tr
      .selectFrom("status")
      .select(["uuid", "name", "isDefault"])
      .execute()

    const statusMap = new Map(statuses.map((s) => [s.name, s.uuid]))
    const defaultStatus = statuses.find((s) => s.name === "To read")!

    const booksToInsert: NewBook[] = []
    const bookToStatusRecords: NewBookToStatus[] = []
    const positionsToInsert: NewPosition[] = []
    const ebooksToInsert: NewEbook[] = []
    const audiobooksToInsert: NewAudiobook[] = []
    const readaloudsToInsert: NewReadaloud[] = []
    const creatorsToInsert: NewCreator[] = []
    const bookToCreatorRecords: NewBookToCreator[] = []
    const seriesToInsert: NewSeries[] = []
    const bookToSeriesRecords: NewBookToSeries[] = []
    const collectionsToInsert: NewCollection[] = []
    const seenCollectionsToUpdate = new Set<UUID>()
    const collectionsToUpdate: CollectionUpdate[] = []
    const bookToCollectionRecords: NewBookToCollection[] = []
    const tagsToInsert: NewTag[] = []
    const bookToTagRecords: NewBookToTag[] = []

    for (const serverBook of serverBooks) {
      const statusName = serverBook.status?.name ?? "To read"
      const statusUuid = statusMap.get(statusName) ?? defaultStatus.uuid
      const { listenerRating } = serverBook

      booksToInsert.push({
        uuid: serverBook.uuid,
        id: serverBook.id,
        title: serverBook.title,
        subtitle: serverBook.subtitle,
        serverUuid: serverUuid,
        description: serverBook.description,
        publicationDate: serverBook.publicationDate,
        listenerRating: listenerRating ? JSON.stringify(listenerRating) : null,
        rating: serverBook.rating,
        language: serverBook.language,
        alignedAt: serverBook.alignedAt,
        alignedByStorytellerVersion: serverBook.alignedByStorytellerVersion,
        alignedWith: serverBook.alignedWith,
        textCoverSha256:
          serverBook.ebook?.cover?.sha256 ??
          serverBook.readaloud?.cover?.sha256 ??
          null,
        audioCoverSha256: serverBook.audiobook?.cover?.sha256 ?? null,
        serverUpdatedAt: serverBook.updatedAt,
        createdAt: serverBook.createdAt,
      })

      bookToStatusRecords.push({
        uuid: randomUUID(),
        username,
        bookUuid: serverBook.uuid,
        statusUuid: statusUuid,
      })

      if (serverBook.position) {
        positionsToInsert.push({
          uuid: randomUUID(),
          bookUuid: serverBook.uuid,
          username,
          locator: JSON.stringify(serverBook.position.locator),
          timestamp: serverBook.position.timestamp,
        })
      }

      if (serverBook.ebook) {
        ebooksToInsert.push({
          uuid: serverBook.ebook.uuid,
          bookUuid: serverBook.uuid,
        })
      }

      if (serverBook.audiobook) {
        audiobooksToInsert.push({
          uuid: serverBook.audiobook.uuid,
          bookUuid: serverBook.uuid,
        })
      }

      if (serverBook.readaloud) {
        readaloudsToInsert.push({
          uuid: serverBook.readaloud.uuid,
          bookUuid: serverBook.uuid,
          status: serverBook.readaloud.status,
        })
      }

      const allCreators = [
        ...serverBook.authors.map((a) => ({ ...a, role: "aut" as const })),
        ...serverBook.narrators.map((n) => ({ ...n, role: "nrt" as const })),
        ...serverBook.creators,
      ]

      for (const creator of allCreators) {
        const existingUuid = existingCreatorMap.get(creator.name)

        if (existingUuid) {
          bookToCreatorRecords.push({
            uuid: randomUUID(),
            bookUuid: serverBook.uuid,
            creatorUuid: existingUuid,
            role: creator.role,
          })
        } else {
          creatorsToInsert.push({
            uuid: creator.uuid,
            name: creator.name,
            fileAs: creator.fileAs,
            serverUuid,
          })

          existingCreatorMap.set(creator.name, creator.uuid)

          bookToCreatorRecords.push({
            uuid: randomUUID(),
            bookUuid: serverBook.uuid,
            creatorUuid: creator.uuid,
            role: creator.role,
          })
        }
      }

      for (const series of serverBook.series) {
        const existingUuid = existingSeriesMap.get(series.name)

        if (existingUuid) {
          bookToSeriesRecords.push({
            uuid: randomUUID(),
            bookUuid: serverBook.uuid,
            seriesUuid: existingUuid,
            featured: series.featured ? "true" : "false",
            position: series.position,
          })
        } else {
          seriesToInsert.push({
            uuid: series.uuid,
            name: series.name,
            serverUuid,
          })

          existingSeriesMap.set(series.name, series.uuid)

          bookToSeriesRecords.push({
            uuid: randomUUID(),
            bookUuid: serverBook.uuid,
            seriesUuid: series.uuid,
            featured: series.featured ? "true" : "false",
            position: series.position,
          })
        }
      }

      for (const collection of serverBook.collections) {
        const existingUuid = existingCollectionMap.get(collection.name)

        if (existingUuid) {
          if (!seenCollectionsToUpdate.has(existingUuid)) {
            seenCollectionsToUpdate.add(existingUuid)
            collectionsToUpdate.push({
              uuid: existingUuid,
              description: collection.description,
              public: collection.public ? "true" : "false",
            })
          }
          bookToCollectionRecords.push({
            uuid: randomUUID(),
            username,
            bookUuid: serverBook.uuid,
            collectionUuid: existingUuid,
          })
        } else {
          collectionsToInsert.push({
            uuid: collection.uuid,
            name: collection.name,
            description: collection.description,
            public: collection.public ? "true" : "false",
            serverUuid,
          })

          existingCollectionMap.set(collection.name, collection.uuid)

          bookToCollectionRecords.push({
            uuid: randomUUID(),
            username,
            bookUuid: serverBook.uuid,
            collectionUuid: collection.uuid,
          })
        }
      }

      for (const tag of serverBook.tags) {
        const existingUuid = existingTagMap.get(tag.name)

        if (existingUuid) {
          bookToTagRecords.push({
            uuid: randomUUID(),
            bookUuid: serverBook.uuid,
            tagUuid: existingUuid,
          })
        } else {
          tagsToInsert.push({
            uuid: tag.uuid,
            name: tag.name,
            serverUuid,
          })

          existingTagMap.set(tag.name, tag.uuid)

          bookToTagRecords.push({
            uuid: randomUUID(),
            bookUuid: serverBook.uuid,
            tagUuid: tag.uuid,
          })
        }
      }
    }

    if (creatorsToInsert.length > 0) {
      const chunks = partitionByLength(creatorsToInsert, 50)
      for (const chunk of chunks) {
        await tr
          .insertInto("creator")
          .values(chunk)
          .onConflict((oc) =>
            oc.column("uuid").doUpdateSet((eb) => ({
              name: eb.ref("excluded.name"),
            })),
          )
          .execute()
      }
    }

    if (seriesToInsert.length > 0) {
      const chunks = partitionByLength(seriesToInsert, 50)
      for (const chunk of chunks) {
        await tr
          .insertInto("series")
          .values(chunk)
          .onConflict((oc) =>
            oc.column("uuid").doUpdateSet((eb) => ({
              name: eb.ref("excluded.name"),
            })),
          )
          .execute()
      }
    }

    if (collectionsToUpdate.length) {
      const chunks = partitionByLength(collectionsToUpdate, 50)
      for (const chunk of chunks) {
        await tr
          .updateTable("collection")
          .from(
            chunk
              .slice(1)
              .reduce(
                (qb, { uuid, description, public: isPublic }) =>
                  qb.union(
                    tr.selectNoFrom([
                      sql<UUID>`${uuid}`.as("uuid"),
                      sql<string>`${description}`.as("description"),
                      sql<"true" | "false">`${isPublic ? "true" : "false"}`.as(
                        "public",
                      ),
                    ]),
                  ),
                tr.selectNoFrom([
                  sql<UUID>`${chunk[0]?.uuid}`.as("uuid"),
                  sql<string>`${chunk[0]?.description}`.as("description"),
                  sql<
                    "true" | "false"
                  >`${chunk[0]?.public ? "true" : "false"}`.as("public"),
                ]),
              )
              .as("data"),
          )
          .set((eb) => ({
            description: eb.ref("data.description"),
            public: eb.ref("data.public"),
          }))
          .whereRef("collection.uuid", "=", "data.uuid")
          .execute()
      }
    }

    if (collectionsToInsert.length > 0) {
      const chunks = partitionByLength(collectionsToInsert, 50)
      for (const chunk of chunks) {
        await tr
          .insertInto("collection")
          .values(chunk)
          .onConflict((oc) =>
            oc.column("uuid").doUpdateSet((eb) => ({
              name: eb.ref("excluded.name"),
              public: eb.ref("excluded.public"),
              description: eb.ref("excluded.description"),
            })),
          )
          .execute()
      }
    }

    if (tagsToInsert.length > 0) {
      const chunks = partitionByLength(tagsToInsert, 50)
      for (const chunk of chunks) {
        await tr.insertInto("tag").values(chunk).execute()
      }
    }

    const bookChunks = partitionByLength(booksToInsert, 50)
    for (const chunk of bookChunks) {
      await tr
        .insertInto("book")
        .values(chunk)
        .onConflict((oc) =>
          oc.column("uuid").doUpdateSet((eb) => ({
            id: eb.ref("excluded.id"),
            title: eb.ref("excluded.title"),
            subtitle: eb.ref("excluded.subtitle"),
            serverUuid: serverUuid,
            description: eb.ref("excluded.description"),
            publicationDate: eb.ref("excluded.publicationDate"),
            listenerRating: eb.ref("excluded.listenerRating"),
            rating: eb.ref("excluded.rating"),
            language: eb.ref("excluded.language"),
            alignedAt: eb.ref("excluded.alignedAt"),
            alignedByStorytellerVersion: eb.ref(
              "excluded.alignedByStorytellerVersion",
            ),
            alignedWith: eb.ref("excluded.alignedWith"),
            createdAt: eb.ref("excluded.createdAt"),
            ebookCoverUrl: null,
            audiobookCoverUrl: null,
            textCoverSha256: eb.ref("excluded.textCoverSha256"),
            audioCoverSha256: eb.ref("excluded.audioCoverSha256"),
            serverUpdatedAt: eb.ref("excluded.serverUpdatedAt"),
          })),
        )
        .execute()
    }

    if (bookToStatusRecords.length > 0) {
      const chunks = partitionByLength(bookToStatusRecords, 50)
      for (const chunk of chunks) {
        await tr
          .insertInto("bookToStatus")
          .values(chunk)
          .onConflict((oc) =>
            oc
              .columns(["bookUuid", "username"])
              .doUpdateSet((eb) => ({
                statusUuid: eb.ref("excluded.statusUuid"),
              }))
              .where("bookToStatus.dirty", "=", "false"),
          )
          .execute()
      }
    }

    if (positionsToInsert.length > 0) {
      const chunks = partitionByLength(positionsToInsert, 50)
      for (const chunk of chunks) {
        await tr
          .insertInto("position")
          .values(chunk as unknown as Insertable<DB["position"]>[])
          .onConflict((oc) =>
            oc
              .columns(["bookUuid", "username"])
              .doUpdateSet((eb) => ({
                locator: eb.ref("excluded.locator"),
                timestamp: eb.ref("excluded.timestamp"),
              }))
              .whereRef("excluded.timestamp", ">", "position.timestamp"),
          )
          .execute()
      }
    }

    if (ebooksToInsert.length > 0) {
      const chunks = partitionByLength(ebooksToInsert, 50)
      for (const chunk of chunks) {
        await tr
          .insertInto("ebook")
          .values(chunk as unknown as Insertable<DB["ebook"]>[])
          .onConflict((oc) => oc.column("bookUuid").doNothing())
          .execute()
      }
    }

    if (audiobooksToInsert.length > 0) {
      const chunks = partitionByLength(audiobooksToInsert, 50)
      for (const chunk of chunks) {
        await tr
          .insertInto("audiobook")
          .values(chunk as unknown as Insertable<DB["audiobook"]>[])
          .onConflict((oc) => oc.column("bookUuid").doNothing())
          .execute()
      }
    }

    if (readaloudsToInsert.length > 0) {
      const chunks = partitionByLength(readaloudsToInsert, 50)
      for (const chunk of chunks) {
        await tr
          .insertInto("readaloud")
          .values(chunk as unknown as Insertable<DB["readaloud"]>)
          .onConflict((oc) =>
            oc.column("bookUuid").doUpdateSet((eb) => ({
              status: eb.ref("excluded.status"),
            })),
          )
          .execute()
      }
    }

    const bookUuidChunks = partitionByLength(
      serverBooks.map((b) => b.uuid),
      50,
    )
    for (const chunk of bookUuidChunks) {
      await tr
        .deleteFrom("bookToCreator")
        .where("bookUuid", "in", chunk)
        .execute()
      await tr
        .deleteFrom("bookToSeries")
        .where("bookUuid", "in", chunk)
        .execute()
      await tr
        .deleteFrom("bookToCollection")
        .where("bookUuid", "in", chunk)
        .where("username", "=", username)
        .execute()
      await tr.deleteFrom("bookToTag").where("bookUuid", "in", chunk).execute()
    }

    if (bookToCreatorRecords.length > 0) {
      const chunks = partitionByLength(bookToCreatorRecords, 50)
      for (const chunk of chunks) {
        await tr
          .insertInto("bookToCreator")
          .values(chunk)
          .onConflict((oc) =>
            oc.columns(["bookUuid", "creatorUuid", "role"]).doNothing(),
          )
          .execute()
      }
    }

    if (bookToSeriesRecords.length > 0) {
      const chunks = partitionByLength(bookToSeriesRecords, 50)
      for (const chunk of chunks) {
        await tr
          .insertInto("bookToSeries")
          .values(chunk)
          .onConflict((oc) =>
            oc
              .column("bookUuid")
              .column("seriesUuid")
              .doUpdateSet((eb) => ({
                featured: eb.ref("excluded.featured"),
                position: eb.ref("excluded.position"),
              })),
          )
          .execute()
      }
    }

    if (bookToCollectionRecords.length > 0) {
      const chunks = partitionByLength(bookToCollectionRecords, 50)
      for (const chunk of chunks) {
        await tr
          .insertInto("bookToCollection")
          .values(chunk)
          .onConflict((oc) =>
            oc.columns(["bookUuid", "username", "collectionUuid"]).doNothing(),
          )
          .execute()
      }
    }

    if (bookToTagRecords.length > 0) {
      const chunks = partitionByLength(bookToTagRecords, 50)
      for (const chunk of chunks) {
        await tr
          .insertInto("bookToTag")
          .values(chunk)
          .onConflict((oc) =>
            oc.column("bookUuid").column("tagUuid").doNothing(),
          )
          .execute()
      }
    }
  })
}

function partitionByLength<T>(input: T[], length: number): [T[], ...T[][]] {
  return input.reduce(
    (acc, element) => {
      const prev = acc[acc.length - 1]!
      if (prev.length < length) {
        prev.push(element)
        return acc
      }
      acc.push([element])
      return acc
    },
    [[]] as [T[], ...T[][]],
  )
}

export function getLegacyBooks(serverUuid: UUID) {
  return db
    .selectFrom("book")
    .select(["uuid", "id"])
    .where("serverUpdatedAt", "is", null)
    .where("id", "is not", null)
    .where((eb) =>
      eb.or([eb("serverUuid", "=", serverUuid), eb("serverUuid", "is", null)]),
    )
    .execute()
}

export async function moveLegacyBookData(
  oldUuid: UUID,
  bookUuid: UUID,
  username: string,
) {
  await db.transaction().execute(async (tr) => {
    // Legacy imported books can have an unassigned row. The first account
    // that receives its replacement owns the old reading activity.
    for (const table of ["bookmark", "highlight"] as const) {
      await tr
        .updateTable(table)
        .set((eb) => ({
          bookUuid,
          username: eb
            .case()
            .when("username", "=", "")
            .then(username)
            .else(eb.ref("username"))
            .end(),
        }))
        .where("bookUuid", "=", oldUuid)
        .execute()
    }
    const positions = await tr
      .selectFrom("position")
      .selectAll()
      .where("bookUuid", "=", oldUuid)
      .execute()
    for (const position of positions) {
      await tr
        .insertInto("position")
        .values({
          ...position,
          uuid: randomUUID(),
          bookUuid,
          username: position.username || username,
          locator: JSON.stringify(
            position.locator,
          ) as unknown as DB["position"]["locator"],
        })
        .onConflict((oc) =>
          oc
            .columns(["bookUuid", "username"])
            .doUpdateSet((eb) => ({
              locator: eb.ref("excluded.locator"),
              timestamp: eb.ref("excluded.timestamp"),
            }))
            .whereRef("excluded.timestamp", ">", "position.timestamp"),
        )
        .execute()
    }
    await tr
      .updateTable("bookPreferences")
      .set({ bookUuid })
      .where("bookUuid", "=", oldUuid)
      .execute()
    const statuses = await tr
      .selectFrom("bookToStatus")
      .selectAll()
      .where("bookUuid", "=", oldUuid)
      .execute()
    for (const status of statuses) {
      await tr
        .insertInto("bookToStatus")
        .values({
          ...status,
          uuid: randomUUID(),
          bookUuid,
          username: status.username || username,
        })
        .onConflict((oc) =>
          oc.columns(["bookUuid", "username"]).doUpdateSet({
            statusUuid: status.statusUuid,
            dirty: status.dirty,
          }),
        )
        .execute()
    }
    for (const [format, cache] of [
      ["ebook", "manifest, positions"],
      ["audiobook", "manifest"],
      ["readaloud", "audio_manifest, epub_manifest, positions, clips"],
    ] as const) {
      const table = sql.table(format)
      const fields = sql.raw(`download_status, download_progress, ${cache}`)
      await sql`UPDATE ${table} SET (${fields}) = (
        SELECT ${fields} FROM ${table} WHERE book_uuid = ${oldUuid}
      ) WHERE book_uuid = ${bookUuid} AND EXISTS (
        SELECT 1 FROM ${table} WHERE book_uuid = ${oldUuid}
      )`.execute(tr)
    }
    await tr.deleteFrom("book").where("uuid", "=", oldUuid).execute()
  })
}
