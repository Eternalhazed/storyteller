CREATE TABLE series_automation (
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  series_uuid TEXT NOT NULL REFERENCES series (uuid) ON DELETE CASCADE,
  keep_next_ready INTEGER NOT NULL DEFAULT 0,
  get_new_releases INTEGER NOT NULL DEFAULT 0,
  releases_checked_at TEXT NOT NULL,
  PRIMARY KEY (user_id, series_uuid)
);

CREATE INDEX idx_series_automation_series ON series_automation (series_uuid);
