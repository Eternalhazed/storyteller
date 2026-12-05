import { sql } from "kysely"

import type { BookWithRelations as ServerBook } from "@storyteller/web/src/database/books"

import { deleteLocalBookFiles } from "@/store/persistence/files"
import type { UUID } from "@/uuid"

import { db } from "./db"
import { type UserBookRating } from "./schema"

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
  const catalog = JSON.stringify(serverBooks)
  await db.transaction().execute(async (tr) => {
    const listed = sql<UUID>`(SELECT json_extract(value, '$.uuid') FROM json_each(${catalog}))`
    await tr
      .deleteFrom("accountBook")
      .where("serverUuid", "=", serverUuid)
      .where("username", "=", username)
      .where("bookUuid", "not in", listed)
      .execute()
    await sql`INSERT INTO account_book (book_uuid, server_uuid, username, user_book_rating)
      SELECT book.uuid, ${serverUuid}, ${username},
        CASE WHEN json_type(entry.value, '$.userBookRating') = 'object'
          THEN json_object(
            'rating', json_extract(entry.value, '$.userBookRating.rating'),
            'review', json_extract(entry.value, '$.userBookRating.review')
          )
        END
      FROM json_each(${catalog}) AS entry
      JOIN book ON book.uuid = json_extract(entry.value, '$.uuid')
      WHERE book.server_uuid = ${serverUuid}
      ON CONFLICT(book_uuid, server_uuid, username) DO UPDATE
      SET user_book_rating = excluded.user_book_rating
      WHERE account_book.user_book_rating IS NOT excluded.user_book_rating`.execute(
      tr,
    )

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
      .set({ lastListBooksResponse: catalog })
      .where("serverUuid", "=", serverUuid)
      .where("username", "=", username)
      .execute()
  })
}

export async function setAccountBookRating(
  { serverUuid, username }: ReaderAccount,
  bookUuid: UUID,
  userBookRating: UserBookRating | null,
) {
  await db
    .updateTable("accountBook")
    .set({ userBookRating: userBookRating && JSON.stringify(userBookRating) })
    .where("serverUuid", "=", serverUuid)
    .where("username", "=", username)
    .where("bookUuid", "=", bookUuid)
    .execute()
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
