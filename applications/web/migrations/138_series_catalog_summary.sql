CREATE TABLE series_catalog_summary (
  series_uuid TEXT PRIMARY KEY NOT NULL REFERENCES series (uuid) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('found', 'not_found')),
  checked_at TEXT NOT NULL,
  books TEXT NOT NULL,
  copies TEXT NOT NULL
);
