CREATE TABLE book_catalog_rating (
  book_uuid TEXT PRIMARY KEY NOT NULL REFERENCES book (uuid) ON DELETE CASCADE,
  asin TEXT,
  rating TEXT,
  checked_at INTEGER NOT NULL
);
