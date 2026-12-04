-- The app's own id for this server, so a notification opens on the right
-- server when the app is signed in to several.
ALTER TABLE user_device
ADD COLUMN app_server_uuid TEXT;

-- Every notification a reader is sent, kept for a week, so an install that
-- cannot use Google push (or a reader who turned it off) can fetch them.
CREATE TABLE user_notification (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  -- One install only (a test notification), or every install when null.
  install_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  channel TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_user_notification_user ON user_notification (user_id, id);
