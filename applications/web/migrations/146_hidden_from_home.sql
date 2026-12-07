-- A reader can hide what Home's activity strip shows without stopping it.
-- Hiding never sets a request's closed_at, which is what stops the request
-- engine, so a hidden request still downloads, imports, syncs and notifies.
-- Hidden items stay in Book activity.
ALTER TABLE book_request
ADD COLUMN hidden_from_home_at TEXT;

-- A narration sync hidden from one reader's Home. The job is the one that
-- reader saw: a newer sync of the book shows on Home again.
CREATE TABLE home_hidden_sync (
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  book_uuid TEXT NOT NULL REFERENCES book (uuid) ON DELETE CASCADE,
  job_uuid TEXT,
  hidden_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, book_uuid)
);
