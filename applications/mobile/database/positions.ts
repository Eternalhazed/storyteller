import { type Insertable, sql } from "kysely"

import { type UUID, randomUUID } from "@/uuid"

import { visibleBookUsername } from "./accounts"
import { db } from "./db"
import { type DB } from "./schema"

export type NewPosition = Omit<Insertable<DB["position"]>, "locator"> & {
  locator: string
}
type PositionUpdate = Pick<NewPosition, "locator" | "timestamp">

export async function updateBookPosition(
  bookUuid: UUID,
  { locator, timestamp }: PositionUpdate,
  username?: string,
) {
  return await writeBookPosition(bookUuid, locator, timestamp, username, false)
}

export async function initializeBookPosition(
  bookUuid: UUID,
  locator: string,
  timestamp: number,
) {
  return await writeBookPosition(bookUuid, locator, timestamp, undefined, true)
}

function writeBookPosition(
  bookUuid: UUID,
  locator: string,
  timestamp: number,
  username: string | undefined,
  initialize: boolean,
) {
  return db
    .insertInto("position")
    .columns(["uuid", "bookUuid", "locator", "timestamp", "username"])
    .expression((eb) =>
      eb
        .selectFrom("visibleBook")
        .select([
          eb.val(randomUUID()).as("uuid"),
          "visibleBook.uuid as bookUuid",
          sql<DB["position"]["locator"]>`${locator}`.as("locator"),
          eb.val(timestamp).as("timestamp"),
          "visibleBook.username",
        ])
        .where("visibleBook.uuid", "=", bookUuid)
        .$if(username !== undefined, (qb) =>
          qb.where("username", "=", username!),
        ),
    )
    .onConflict((oc) => {
      const key = oc.columns(["bookUuid", "username"])
      if (initialize) return key.doNothing()
      return key
        .doUpdateSet((eb) => ({
          locator: eb.ref("excluded.locator"),
          timestamp: eb.ref("excluded.timestamp"),
        }))
        .whereRef("excluded.timestamp", ">=", "position.timestamp")
    })
    .execute()
}

export async function getBookPosition(bookUuid: UUID) {
  return await db
    .selectFrom("position")
    .selectAll()
    .where("bookUuid", "=", bookUuid)
    .where("username", "=", visibleBookUsername(bookUuid))
    .executeTakeFirst()
}

export async function getDownloadedPositions() {
  return await db
    .selectFrom("position")
    .selectAll("position")
    .innerJoin("book", "book.uuid", "position.bookUuid")
    .innerJoin("visibleBook", "visibleBook.uuid", "book.uuid")
    .whereRef("position.username", "=", "visibleBook.username")
    .select(["book.serverUuid"])
    .leftJoin("ebook", "book.uuid", "ebook.bookUuid")
    .leftJoin("audiobook", "book.uuid", "audiobook.bookUuid")
    .leftJoin("readaloud", "book.uuid", "readaloud.bookUuid")
    .where("book.serverUuid", "is not", null)
    .where((eb) =>
      eb.or([
        eb("ebook.downloadStatus", "=", "DOWNLOADED"),
        eb("audiobook.downloadStatus", "=", "DOWNLOADED"),
        eb("readaloud.downloadStatus", "=", "DOWNLOADED"),
      ]),
    )
    .execute()
}
