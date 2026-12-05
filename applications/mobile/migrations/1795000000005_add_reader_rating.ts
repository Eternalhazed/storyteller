import { type Kysely, sql } from "kysely"

export async function up(db: Kysely<unknown>) {
  await db.schema
    .alterTable("accountBook")
    .addColumn("userBookRating", "text")
    .execute()

  await sql`UPDATE account_book AS ab
    SET user_book_rating = json_object(
      'rating', json_extract(entry.value, '$.userBookRating.rating'),
      'review', json_extract(entry.value, '$.userBookRating.review')
    )
    FROM server_account AS sa, json_each(sa.last_list_books_response) AS entry
    WHERE ab.server_uuid = sa.server_uuid AND ab.username = sa.username
      AND ab.book_uuid = json_extract(entry.value, '$.uuid')
      AND json_type(entry.value, '$.userBookRating') = 'object'`.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await db.schema
    .alterTable("accountBook")
    .dropColumn("userBookRating")
    .execute()
}
