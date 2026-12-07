-- What the reading helper did on each turn, and which releases the request
-- picker listed, so a reader's report can be checked afterwards. Rows belong
-- to one reader, are read one reader at a time, hold no keys or tokens, and
-- are deleted after 30 days.
CREATE TABLE helper_trace (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  reader_text TEXT NOT NULL,
  reply TEXT,
  limits TEXT NOT NULL DEFAULT '{}',
  model TEXT NOT NULL,
  tool_calls TEXT NOT NULL DEFAULT '[]',
  dropped TEXT NOT NULL DEFAULT '[]',
  picks TEXT NOT NULL DEFAULT '[]',
  cost_microusd INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_helper_trace_user ON helper_trace (user_id, created_at);

CREATE INDEX idx_helper_trace_created ON helper_trace (created_at);

CREATE TABLE release_search_snapshot (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  work TEXT NOT NULL,
  ebooks TEXT NOT NULL DEFAULT '[]',
  audios TEXT NOT NULL DEFAULT '[]',
  recommended TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_release_search_snapshot_user ON release_search_snapshot (user_id, created_at);

CREATE INDEX idx_release_search_snapshot_created ON release_search_snapshot (created_at);
