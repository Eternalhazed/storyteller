import { type Kysely, sql } from "kysely"

export async function up(db: Kysely<unknown>) {
  await sql`CREATE TABLE server_account (
    server_uuid TEXT NOT NULL REFERENCES server(uuid) ON DELETE CASCADE,
    username TEXT NOT NULL,
    last_list_books_response TEXT,
    PRIMARY KEY (server_uuid, username)
  )`.execute(db)
  await sql`CREATE TABLE account_book (
    book_uuid TEXT NOT NULL REFERENCES book(uuid) ON DELETE CASCADE,
    server_uuid TEXT NOT NULL,
    username TEXT NOT NULL,
    PRIMARY KEY (book_uuid, server_uuid, username),
    FOREIGN KEY (server_uuid, username) REFERENCES server_account(server_uuid, username) ON DELETE CASCADE
  )`.execute(db)
  await sql`CREATE INDEX account_book_by_account ON account_book(server_uuid, username, book_uuid)`.execute(
    db,
  )
  await sql`CREATE INDEX book_by_server ON book(server_uuid)`.execute(db)

  await sql`INSERT INTO server_account (server_uuid, username)
    SELECT uuid, username FROM server WHERE username IS NOT NULL`.execute(db)
  // The old cache is not proof of which account saw a book. Use it for the
  // installed account's initial view, but require a full sync for its baseline.
  await sql`INSERT INTO account_book (book_uuid, server_uuid, username)
    SELECT b.uuid, s.uuid, s.username FROM book b JOIN server s ON s.uuid = b.server_uuid
    WHERE s.username IS NOT NULL AND s.last_list_books_response IS NULL
    UNION ALL
    SELECT b.uuid, s.uuid, s.username
    FROM server s JOIN json_each(s.last_list_books_response) listed
    JOIN book b ON b.uuid = json_extract(listed.value, '$.uuid') AND b.server_uuid = s.uuid
    WHERE s.username IS NOT NULL`.execute(db)
  await sql`ALTER TABLE server DROP COLUMN last_list_books_response`.execute(db)

  for (const table of ["bookmark", "highlight", "shelf"] as const) {
    await sql`ALTER TABLE ${sql.table(table)} ADD COLUMN username TEXT NOT NULL DEFAULT ''`.execute(
      db,
    )
    if (table === "shelf") {
      await sql`UPDATE shelf SET username = coalesce((
        SELECT username FROM server WHERE server.uuid = shelf.server_uuid
      ), '')`.execute(db)
    } else {
      await sql`UPDATE ${sql.table(table)} SET username = coalesce((
        SELECT s.username FROM book b JOIN server s ON s.uuid = b.server_uuid
        WHERE b.uuid = ${sql.ref(`${table}.book_uuid`)}
      ), '')`.execute(db)
      await sql`CREATE INDEX ${sql.id(`${table}_by_book_account`)} ON ${sql.table(table)}(book_uuid, username)`.execute(
        db,
      )
    }
  }
  await sql`CREATE INDEX shelf_by_account ON shelf(server_uuid, username)`.execute(
    db,
  )

  for (const [table, fields, definitions, unique] of [
    [
      "position",
      "locator, timestamp",
      "locator TEXT NOT NULL, timestamp REAL NOT NULL",
      "book_uuid, username",
    ],
    [
      "book_to_status",
      "status_uuid, dirty",
      "status_uuid TEXT NOT NULL, dirty TEXT NOT NULL DEFAULT 'false'",
      "book_uuid, username",
    ],
    [
      "book_to_collection",
      "collection_uuid",
      "collection_uuid TEXT NOT NULL REFERENCES collection(uuid) ON DELETE CASCADE",
      "book_uuid, username, collection_uuid",
    ],
  ] as const) {
    await sql`CREATE TABLE scoped_reader_data (
      uuid TEXT PRIMARY KEY NOT NULL,
      book_uuid TEXT NOT NULL REFERENCES book(uuid) ON DELETE CASCADE,
      username TEXT NOT NULL DEFAULT '',
      ${sql.raw(definitions)},
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (${sql.raw(unique)})
    )`.execute(db)
    await sql`INSERT INTO scoped_reader_data (uuid, book_uuid, username, ${sql.raw(fields)}, created_at, updated_at)
      SELECT old.uuid, old.book_uuid, coalesce(s.username, ''), old.${sql.raw(fields.replaceAll(", ", ", old."))}, old.created_at, old.updated_at
      FROM ${sql.table(table)} old JOIN book b ON b.uuid = old.book_uuid
      LEFT JOIN server s ON s.uuid = b.server_uuid`.execute(db)
    await sql`DROP TABLE ${sql.table(table)}`.execute(db)
    await sql`ALTER TABLE scoped_reader_data RENAME TO ${sql.table(table)}`.execute(
      db,
    )
    await sql`CREATE TRIGGER ${sql.id(`${table}_trigger`)} AFTER UPDATE ON ${sql.table(table)}
      FOR EACH ROW BEGIN
        UPDATE ${sql.table(table)} SET updated_at = CURRENT_TIMESTAMP WHERE uuid = NEW.uuid;
      END`.execute(db)
  }
  await sql`CREATE INDEX book_to_collection_by_collection ON book_to_collection(collection_uuid, username)`.execute(
    db,
  )

  await sql`CREATE VIEW visible_book AS
    SELECT b.uuid, coalesce(s.username, '') AS username
    FROM book b LEFT JOIN server s ON s.uuid = b.server_uuid
    WHERE b.server_uuid IS NULL OR EXISTS (
      SELECT 1 FROM account_book ab
      WHERE ab.book_uuid = b.uuid AND ab.server_uuid = b.server_uuid AND ab.username = s.username
    )`.execute(db)
}
