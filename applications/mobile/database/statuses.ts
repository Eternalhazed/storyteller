import { type Selectable } from "kysely"

import { type UUID } from "@/uuid"

import { db } from "./db"
import { type DB } from "./schema"

export type Status = Selectable<DB["status"]>

export function getStatus(uuid: UUID) {
  return db
    .selectFrom("status")
    .selectAll()
    .where("uuid", "=", uuid)
    .executeTakeFirstOrThrow()
}
export function getStatusByName(name: string) {
  return db
    .selectFrom("status")
    .selectAll()
    .where("name", "=", name)
    .executeTakeFirstOrThrow()
}

export function getStatuses() {
  return db.selectFrom("status").selectAll().execute()
}

export function getDirtyStatuses() {
  return db
    .selectFrom("status")
    .selectAll("status")
    .innerJoin("bookToStatus", "bookToStatus.statusUuid", "status.uuid")
    .innerJoin("visibleBook", "visibleBook.uuid", "bookToStatus.bookUuid")
    .innerJoin("book", "book.uuid", "bookToStatus.bookUuid")
    .whereRef("bookToStatus.username", "=", "visibleBook.username")
    .select([
      "bookToStatus.bookUuid",
      "bookToStatus.dirty",
      "bookToStatus.username",
      "book.serverUuid",
    ])
    .where("book.serverUuid", "is not", null)
    .where("bookToStatus.dirty", "=", "true")
    .execute()
}

export async function setBookStatusClean(
  bookUuid: UUID,
  username: string,
  statusUuid: UUID,
) {
  await db
    .updateTable("bookToStatus")
    .set({ dirty: "false" })
    .where("bookUuid", "=", bookUuid)
    .where("username", "=", username)
    .where("statusUuid", "=", statusUuid)
    .execute()
}
