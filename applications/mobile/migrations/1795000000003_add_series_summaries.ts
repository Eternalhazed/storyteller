import { type Kysely } from "kysely"

export async function up(db: Kysely<unknown>) {
  await db.schema
    .alterTable("serverAccount")
    .addColumn("seriesSummaries", "text")
    .execute()
}

export async function down(db: Kysely<unknown>) {
  await db.schema
    .alterTable("serverAccount")
    .dropColumn("seriesSummaries")
    .execute()
}
