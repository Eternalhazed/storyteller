import { type Kysely } from "kysely"

export async function up(db: Kysely<unknown>) {
  await db.schema
    .alterTable("book")
    .addColumn("listenerRating", "text")
    .execute()
}

export async function down(db: Kysely<unknown>) {
  await db.schema.alterTable("book").dropColumn("listenerRating").execute()
}
