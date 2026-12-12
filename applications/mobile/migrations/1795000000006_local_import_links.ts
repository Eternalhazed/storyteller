import { type Kysely, sql } from "kysely"

// Older imports linked a book to every matching name, even matches from a
// server. Keep the earliest device identity, just as a new import does. Never
// rewrite a server book, the metadata itself, or distinct contributor roles.
export async function up(db: Kysely<unknown>) {
  for (const kind of ["creator", "series", "tag"] as const) {
    const links = sql.table(`book_to_${kind}`)
    const metadata = sql.table(kind)
    const foreignKey = sql.ref(`link.${kind}_uuid`)
    const role = kind === "creator" ? sql`, link.role` : sql``
    await sql`
      WITH duplicates AS (
        SELECT link.uuid, row_number() OVER (
          PARTITION BY link.book_uuid, entry.name ${role}
          ORDER BY entry.server_uuid IS NOT NULL, entry.rowid, link.rowid
        ) AS ordinal
        FROM ${links} AS link
        JOIN book ON book.uuid = link.book_uuid
        JOIN ${metadata} AS entry ON entry.uuid = ${foreignKey}
        WHERE book.server_uuid IS NULL
      )
      DELETE FROM ${links} WHERE uuid IN (
        SELECT uuid FROM duplicates WHERE ordinal > 1
      )`.execute(db)
  }
}
