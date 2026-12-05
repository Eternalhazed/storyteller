import { type Insertable, type Selectable, sql } from "kysely"

import { type UUID } from "@/uuid"

import { visibleBookUsername } from "./accounts"
import { db } from "./db"
import { type DB } from "./schema"

export type Bookmark = Selectable<DB["bookmark"]>
export type NewBookmark = Omit<
  Insertable<DB["bookmark"]>,
  "locator" | "username"
> & {
  locator: string
}

export async function getBookBookmarks(bookUuid: UUID) {
  return await db
    .selectFrom("bookmark")
    .selectAll()
    .where("bookUuid", "=", bookUuid)
    .where("username", "=", visibleBookUsername(bookUuid))
    .execute()
}

export async function createBookmark(bookmark: NewBookmark) {
  const result = await db
    .insertInto("bookmark")
    .columns(["uuid", "bookUuid", "locator", "username"])
    .expression((eb) =>
      eb
        .selectFrom("visibleBook")
        .select([
          eb.val(bookmark.uuid).as("uuid"),
          "visibleBook.uuid as bookUuid",
          sql<Bookmark["locator"]>`${bookmark.locator}`.as("locator"),
          "visibleBook.username",
        ])
        .where("visibleBook.uuid", "=", bookmark.bookUuid),
    )
    .executeTakeFirst()
  if (result.numInsertedOrUpdatedRows === 0n) {
    throw new Error(
      "Cannot bookmark a book outside the current reader's library",
    )
  }
}

export async function deleteBookmarks(bookUuid: UUID, bookmarkUuids: UUID[]) {
  await db
    .deleteFrom("bookmark")
    .where("bookUuid", "=", bookUuid)
    .where("username", "=", visibleBookUsername(bookUuid))
    .where("uuid", "in", bookmarkUuids)
    .execute()
}
