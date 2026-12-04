import { sql } from "kysely"

import type { BookWithRelations as ServerBook } from "@storyteller/web/src/database/books"

import { deleteLocalBookFiles } from "@/store/persistence/files"
import type { UUID } from "@/uuid"

import { db } from "./db"

export type ReaderAccount = { serverUuid: UUID; username: string }

export function visibleBookUsername(bookUuid: UUID) {
  return db
    .selectFrom("visibleBook")
    .select("username")
    .where("uuid", "=", bookUuid)
}

export async function getLastListBooksResponse({
  serverUuid,
  username,
}: ReaderAccount) {
  const account = await db
    .selectFrom("serverAccount")
    .select("lastListBooksResponse")
    .where("serverUuid", "=", serverUuid)
    .where("username", "=", username)
    .executeTakeFirst()
  return account?.lastListBooksResponse as unknown as
    | ServerBook[]
    | null
    | undefined
}

export async function activateReaderAccount({
  serverUuid,
  username,
}: ReaderAccount) {
  return db.transaction().execute(async (tr) => {
    const previous = await tr
      .selectFrom("server")
      .select("username")
      .where("uuid", "=", serverUuid)
      .executeTakeFirstOrThrow()
    await tr
      .insertInto("serverAccount")
      .values({ serverUuid, username })
      .onConflict((oc) => oc.columns(["serverUuid", "username"]).doNothing())
      .execute()

    // A pre-account installation may still have books from the legacy server.
    // Only its first authenticated account can inherit unassigned server data.
    if (previous.username === null) {
      const books = tr
        .selectFrom("book")
        .select("uuid")
        .where("serverUuid", "=", serverUuid)
      for (const table of [
        "bookmark",
        "highlight",
        "position",
        "bookToStatus",
        "bookToCollection",
      ] as const) {
        await tr
          .updateTable(table)
          .set({ username })
          .where("username", "=", "")
          .where("bookUuid", "in", books)
          .execute()
      }
      await tr
        .updateTable("shelf")
        .set({ username })
        .where("username", "=", "")
        .where("serverUuid", "=", serverUuid)
        .execute()
    }
    await tr
      .updateTable("server")
      .set({ username })
      .where("uuid", "=", serverUuid)
      .execute()
    return previous.username !== username
  })
}

export async function storeAccountCatalog(
  { serverUuid, username }: ReaderAccount,
  serverBooks: ServerBook[],
  activeDownload?: UUID,
) {
  const bookUuids = JSON.stringify(serverBooks.map((book) => book.uuid))
  await db.transaction().execute(async (tr) => {
    const listed = sql<UUID>`(SELECT value FROM json_each(${bookUuids}))`
    await tr
      .deleteFrom("accountBook")
      .where("serverUuid", "=", serverUuid)
      .where("username", "=", username)
      .where("bookUuid", "not in", listed)
      .execute()
    await sql`INSERT INTO account_book (book_uuid, server_uuid, username)
      SELECT uuid, ${serverUuid}, ${username} FROM book
      WHERE server_uuid = ${serverUuid} AND uuid IN ${listed}
      ON CONFLICT(book_uuid, server_uuid, username) DO NOTHING`.execute(tr)

    const orphans = await tr
      .selectFrom("book")
      .select("book.uuid")
      .where("book.serverUuid", "=", serverUuid)
      .$if(!!activeDownload, (qb) =>
        qb.where("book.uuid", "!=", activeDownload!),
      )
      .where(({ exists, not, selectFrom }) =>
        not(
          exists(
            selectFrom("accountBook")
              .select("bookUuid")
              .whereRef("bookUuid", "=", "book.uuid"),
          ),
        ),
      )
      .where(({ exists, not, selectFrom }) =>
        not(
          exists(
            selectFrom("bookmark")
              .select("bookUuid")
              .whereRef("bookUuid", "=", "book.uuid"),
          ),
        ),
      )
      .where(({ exists, not, selectFrom }) =>
        not(
          exists(
            selectFrom("highlight")
              .select("bookUuid")
              .whereRef("bookUuid", "=", "book.uuid"),
          ),
        ),
      )
      .where(({ exists, not, selectFrom }) =>
        not(
          exists(
            selectFrom("position")
              .select("bookUuid")
              .whereRef("bookUuid", "=", "book.uuid"),
          ),
        ),
      )
      .where(({ exists, not, selectFrom }) =>
        not(
          exists(
            selectFrom("bookToStatus")
              .innerJoin("status", "status.uuid", "bookToStatus.statusUuid")
              .select("bookUuid")
              .whereRef("bookUuid", "=", "book.uuid")
              .where((eb) =>
                eb.or([
                  eb("bookToStatus.dirty", "=", "true"),
                  eb("status.name", "!=", "To read"),
                ]),
              ),
          ),
        ),
      )
      .execute()
    // Keep the row if file deletion fails so a later list can retry cleanup.
    for (const { uuid } of orphans) {
      await deleteLocalBookFiles(uuid)
      await tr.deleteFrom("book").where("uuid", "=", uuid).execute()
    }

    await tr
      .updateTable("serverAccount")
      .set({ lastListBooksResponse: JSON.stringify(serverBooks) })
      .where("serverUuid", "=", serverUuid)
      .where("username", "=", username)
      .execute()
  })
}

export async function accountListsBook(
  { serverUuid, username }: ReaderAccount,
  bookUuid: UUID,
) {
  return !!(await db
    .selectFrom("accountBook")
    .select("bookUuid")
    .where("serverUuid", "=", serverUuid)
    .where("username", "=", username)
    .where("bookUuid", "=", bookUuid)
    .executeTakeFirst())
}
