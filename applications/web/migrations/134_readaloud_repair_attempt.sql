CREATE TABLE readaloud_repair_attempt (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  book_uuid TEXT NOT NULL REFERENCES book (uuid) ON DELETE CASCADE,
  fingerprint TEXT,
  reason TEXT NOT NULL CHECK (reason IN ('device-error', 'sync-failed')),
  outcome TEXT NOT NULL CHECK (outcome IN ('fixed', 'repairing', 'device', 'unavailable')),
  counts_toward_limit INTEGER NOT NULL CHECK (counts_toward_limit IN (0, 1)),
  queued_resync INTEGER NOT NULL CHECK (queued_resync IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_readaloud_repair_daily ON readaloud_repair_attempt (book_uuid, created_at)
WHERE counts_toward_limit = 1;

CREATE INDEX idx_readaloud_repair_resync ON readaloud_repair_attempt (book_uuid, fingerprint)
WHERE queued_resync = 1 AND reason = 'device-error';
