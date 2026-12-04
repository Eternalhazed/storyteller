import { type Insertable, type Selectable, type Updateable } from "kysely"

import { type Collection as ServerCollection } from "@storyteller/web/src/database/collections"

import { type UUID } from "@/uuid"

import { db } from "./db"
import { type DB } from "./schema"

export type Collection = Selectable<DB["collection"]>
export type NewCollection = Insertable<DB["collection"]>
export type CollectionUpdate = Updateable<DB["collection"]>

export async function updateCollectionFromServer(
  serverCollection: ServerCollection,
) {
  await db.transaction().execute(async (tr) => {
    const existing = await db
      .selectFrom("collection")
      .select("uuid")
      .where("uuid", "=", serverCollection.uuid)
      .execute()

    if (existing) {
      await tr
        .updateTable("collection")
        .set({
          name: serverCollection.name,
          description: serverCollection.description,
          public: serverCollection.public ? "true" : "false",
        })
        .where("uuid", "=", serverCollection.uuid)
        .execute()
    }
  })
}

function visibleCollections() {
  return db
    .selectFrom("collection")
    .selectAll()
    .where((eb) =>
      eb.or([
        eb("collection.serverUuid", "is", null),
        eb.exists(
          eb
            .selectFrom("bookToCollection")
            .innerJoin(
              "visibleBook",
              "visibleBook.uuid",
              "bookToCollection.bookUuid",
            )
            .select("bookToCollection.bookUuid")
            .whereRef("bookToCollection.collectionUuid", "=", "collection.uuid")
            .whereRef("bookToCollection.username", "=", "visibleBook.username"),
        ),
      ]),
    )
}

export async function getCollections() {
  return visibleCollections().execute()
}

export async function getCollection(uuid: UUID) {
  return visibleCollections().where("uuid", "=", uuid).executeTakeFirstOrThrow()
}
