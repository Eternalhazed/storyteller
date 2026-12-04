import { type Insertable, type Selectable, type Updateable, sql } from "kysely"

import { type UUID } from "@/uuid"

import { visibleBookUsername } from "./accounts"
import { db } from "./db"
import { type DB } from "./schema"

export type Highlight = Selectable<DB["highlight"]>
export type HighlightUpdate = Pick<Updateable<DB["highlight"]>, "color">
export type NewHighlight = Omit<
  Insertable<DB["highlight"]>,
  "locator" | "username"
> & {
  locator: string
}

export async function getHighlight(uuid: UUID) {
  return (
    (await db
      .selectFrom("highlight")
      .selectAll()
      .where("uuid", "=", uuid)
      .where("username", "=", visibleHighlightUsername)
      .executeTakeFirst()) ?? null
  )
}

export async function getBookHighlights(bookUuid: UUID) {
  return await db
    .selectFrom("highlight")
    .selectAll()
    .where("bookUuid", "=", bookUuid)
    .where("username", "=", visibleBookUsername(bookUuid))
    .execute()
}

export async function createHighlight(highlight: NewHighlight) {
  await db
    .insertInto("highlight")
    .columns(["uuid", "bookUuid", "locator", "color", "username"])
    .expression((eb) =>
      eb
        .selectFrom("visibleBook")
        .select([
          eb.val(highlight.uuid).as("uuid"),
          "visibleBook.uuid as bookUuid",
          sql<Highlight["locator"]>`${highlight.locator}`.as("locator"),
          eb.val(highlight.color).as("color"),
          "visibleBook.username",
        ])
        .where("visibleBook.uuid", "=", highlight.bookUuid),
    )
    .execute()
}

export async function updateHighlight(uuid: UUID, update: HighlightUpdate) {
  await db
    .updateTable("highlight")
    .set(update)
    .where("uuid", "=", uuid)
    .where("username", "=", visibleHighlightUsername)
    .execute()
}

export async function deleteHighlight(uuid: UUID) {
  await db
    .deleteFrom("highlight")
    .where("uuid", "=", uuid)
    .where("username", "=", visibleHighlightUsername)
    .execute()
}

function visibleHighlightUsername() {
  return db
    .selectFrom("visibleBook")
    .select("username")
    .whereRef("visibleBook.uuid", "=", sql<UUID>`highlight.book_uuid`)
}
