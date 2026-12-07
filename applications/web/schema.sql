CREATE TABLE "migration" (
  id INTEGER PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER migration_update_trigger AFTER
UPDATE ON migration FOR EACH ROW BEGIN
UPDATE migration
SET
  updated_at = CURRENT_TIMESTAMP
WHERE
  id = OLD.id;

END;
CREATE TABLE "book" (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  title TEXT NOT NULL,
  /* Maintain the old integer ids to avoid breaking changes */
  id INTEGER,
  language TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
, publication_date TEXT, aligned_by_storyteller_version TEXT, aligned_at TEXT, aligned_with TEXT, description TEXT, rating REAL, subtitle TEXT, "duration" real, "page_count" integer, asset_dir text NOT NULL DEFAULT '', "cover_colors_override" text, release_date TEXT);
CREATE TABLE "user_permission" (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  id INTEGER,
  book_create BOOLEAN NOT NULL DEFAULT 0,
  book_read BOOLEAN NOT NULL DEFAULT 0,
  book_process BOOLEAN NOT NULL DEFAULT 0,
  book_download BOOLEAN NOT NULL DEFAULT 0,
  book_list BOOLEAN NOT NULL DEFAULT 0,
  user_create BOOLEAN NOT NULL DEFAULT 0,
  user_list BOOLEAN NOT NULL DEFAULT 0,
  user_read BOOLEAN NOT NULL DEFAULT 0,
  user_delete BOOLEAN NOT NULL DEFAULT 0,
  settings_update BOOLEAN NOT NULL DEFAULT 0,
  book_delete BOOLEAN NOT NULL DEFAULT 0,
  book_update BOOLEAN NOT NULL DEFAULT 0,
  invite_list BOOLEAN NOT NULL DEFAULT 0,
  invite_delete BOOLEAN NOT NULL DEFAULT 0,
  user_update BOOLEAN NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
, collection_create BOOLEAN NOT NULL DEFAULT 0, user_password_reset BOOLEAN NOT NULL DEFAULT 0, epoch INTEGER NOT NULL DEFAULT 0);
CREATE TABLE "settings" (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  id INTEGER,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "token_revokation" (
  token TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER token_revokation_update_trigger AFTER
UPDATE ON token_revokation FOR EACH ROW BEGIN
UPDATE token_revokation
SET
  updated_at = CURRENT_TIMESTAMP
WHERE
  token = OLD.token;

END;
CREATE TABLE status (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  name TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
, label TEXT);
CREATE TABLE "user" (
  id TEXT PRIMARY KEY DEFAULT (uuid ()),
  user_permission_uuid TEXT NOT NULL,
  username TEXT,
  email TEXT NOT NULL UNIQUE,
  invite_key TEXT UNIQUE,
  invite_accepted TEXT,
  name TEXT,
  hashed_password TEXT,
  email_verified TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_permission_uuid) REFERENCES user_permission (uuid) ON DELETE CASCADE
);
CREATE TABLE verification_token (
  identifier TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  expires TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER verification_token_update_trigger AFTER
UPDATE ON verification_token FOR EACH ROW BEGIN
UPDATE verification_token
SET
  updated_at = CURRENT_TIMESTAMP
WHERE
  token = OLD.token;

END;
CREATE TABLE creator (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  id INTEGER,
  name TEXT NOT NULL UNIQUE,
  file_as TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE tag (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
, icon TEXT, color TEXT);
CREATE TABLE series (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE changelog (
  uuid text PRIMARY KEY DEFAULT (uuid ()),
  tag_name text NOT NULL UNIQUE,
  version text NOT NULL,
  component text NOT NULL,
  description text,
  released_at text NOT NULL,
  created_at text NOT NULL DEFAULT (datetime ('now')),
  updated_at text NOT NULL DEFAULT (datetime ('now'))
);
CREATE INDEX idx_changelog_component_released_at ON changelog (component, released_at DESC);
CREATE UNIQUE INDEX idx_settings_name ON settings (name);
CREATE TABLE "collection" (
          uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
          name TEXT NOT NULL UNIQUE,
          public BOOLEAN NOT NULL DEFAULT 0,
          description TEXT,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        , icon TEXT, color TEXT);
CREATE UNIQUE INDEX idx_book_asset_dir ON book (asset_dir);
CREATE TABLE shelf (
        uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid()),
        user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT,
        filter TEXT,
        order_by TEXT NOT NULL DEFAULT 'createdAt',
        order_direction TEXT NOT NULL DEFAULT 'desc',
        limit_count INTEGER,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      , icon TEXT, color TEXT);
CREATE TABLE shelf_book (
        uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid()),
        shelf_uuid TEXT NOT NULL REFERENCES shelf(uuid) ON DELETE CASCADE,
        book_uuid TEXT NOT NULL REFERENCES book(uuid) ON DELETE CASCADE,
        position INTEGER,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
CREATE INDEX idx_shelf_book_shelf ON shelf_book(shelf_uuid)
    ;
CREATE INDEX idx_shelf_book_book ON shelf_book(book_uuid)
    ;
CREATE TABLE shelf_filter_reference (
        uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid()),
        shelf_uuid TEXT NOT NULL REFERENCES shelf(uuid) ON DELETE CASCADE,
        entity_type TEXT NOT NULL,
        entity_uuid TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
CREATE INDEX idx_shelf_filter_ref_shelf ON shelf_filter_reference(shelf_uuid)
    ;
CREATE TABLE "home_section" (
        uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid()),
        user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
        shelf_uuid TEXT REFERENCES shelf(uuid) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        position INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      , enabled integer NOT NULL DEFAULT 1, config text);
CREATE INDEX idx_home_section_user ON home_section(user_id);
CREATE TABLE sidebar_item (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  builtin_key TEXT,
  collection_uuid TEXT REFERENCES collection (uuid) ON DELETE CASCADE,
  shelf_uuid TEXT REFERENCES shelf (uuid) ON DELETE CASCADE,
  position integer NOT NULL,
  hidden integer NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
, group_uuid TEXT REFERENCES sidebar_group (uuid) ON DELETE CASCADE);
CREATE INDEX idx_sidebar_item_user ON sidebar_item (user_id);
CREATE TABLE external_source (
  uuid text PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  name text NOT NULL UNIQUE,
  kind text UNIQUE,
  logo text,
  color text,
  url text,
  rating_min real,
  rating_max real,
  rating_icon text,
  created_at text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at text NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE identifier_type (
  uuid text PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  name text NOT NULL UNIQUE,
  kind text UNIQUE,
  url_template text,
  external_source_uuid text,
  created_at text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (external_source_uuid) REFERENCES external_source (uuid) ON DELETE SET NULL
);
CREATE TABLE identifier (
  uuid text PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  book_uuid text NOT NULL,
  identifier_type_uuid text NOT NULL,
  value text NOT NULL,
  ebook_uuid text,
  audiobook_uuid text,
  readaloud_uuid text,
  created_at text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE,
  FOREIGN KEY (identifier_type_uuid) REFERENCES identifier_type (uuid) ON DELETE CASCADE,
  FOREIGN KEY (ebook_uuid) REFERENCES ebook (uuid) ON DELETE CASCADE,
  FOREIGN KEY (audiobook_uuid) REFERENCES audiobook (uuid) ON DELETE CASCADE,
  FOREIGN KEY (readaloud_uuid) REFERENCES readaloud (uuid) ON DELETE CASCADE,
  CHECK (
    (ebook_uuid IS NOT NULL) + (audiobook_uuid IS NOT NULL) + (readaloud_uuid IS NOT NULL) <= 1
  )
);
CREATE TABLE external_data (
  uuid text PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  identifier_uuid text NOT NULL,
  external_source_uuid text NOT NULL,
  rating real NOT NULL,
  fetched_at text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (identifier_uuid) REFERENCES identifier (uuid) ON DELETE CASCADE,
  FOREIGN KEY (external_source_uuid) REFERENCES external_source (uuid) ON DELETE CASCADE,
  UNIQUE (identifier_uuid, external_source_uuid)
);
CREATE TABLE sidebar_group (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position integer NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
, kind TEXT, hidden INTEGER NOT NULL DEFAULT 0);
CREATE INDEX idx_sidebar_group_user ON sidebar_group (user_id);
CREATE TABLE book_to_creator (
  uuid text PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  book_uuid text NOT NULL,
  creator_uuid text NOT NULL,
  role TEXT,
  created_at text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- cascade! for real!
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE,
  -- this is more rare, but still possible
  FOREIGN KEY (creator_uuid) REFERENCES "creator" (uuid) ON DELETE CASCADE
);
CREATE INDEX idx_book_to_creator_book_role ON book_to_creator (book_uuid, ROLE);
CREATE INDEX idx_book_to_creator_creator ON book_to_creator (creator_uuid);
CREATE TABLE import_rule_to_collection (
  import_rule_uuid text NOT NULL REFERENCES import_rule (uuid) ON DELETE CASCADE, -- this was referencing _temp_import_rule instead
  collection_uuid text NOT NULL REFERENCES collection (uuid) ON DELETE CASCADE,
  PRIMARY KEY (import_rule_uuid, collection_uuid)
);
CREATE TABLE job (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'QUEUED',
  position INTEGER NOT NULL DEFAULT 0,
  book_uuid TEXT REFERENCES book (uuid) ON DELETE CASCADE,
  restart TEXT,
  config TEXT,
  stage TEXT,
  progress REAL NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at TEXT,
  finished_at TEXT
, stats TEXT, interrupted_count INTEGER NOT NULL DEFAULT 0, progress_estimate TEXT);
CREATE INDEX idx_job_status_position ON job (status, position);
CREATE UNIQUE INDEX idx_sidebar_group_user_kind ON sidebar_group (user_id, kind) WHERE kind IS NOT NULL;
CREATE TABLE position(
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL,
  book_uuid TEXT NOT NULL,
  locator TEXT NOT NULL,
  timestamp REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE,
  UNIQUE (user_id, book_uuid)
);
CREATE TRIGGER position_update_trigger AFTER
UPDATE ON position FOR EACH ROW BEGIN
UPDATE position
SET
  updated_at = CURRENT_TIMESTAMP
WHERE
  uuid = OLD.uuid;

END;
CREATE INDEX idx_position_book ON position(book_uuid);
CREATE TABLE book_to_status (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  book_uuid TEXT NOT NULL,
  status_uuid TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE,
  FOREIGN KEY (status_uuid) REFERENCES status (uuid) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE
);
CREATE INDEX idx_book_to_status_book_user ON book_to_status (book_uuid, user_id);
CREATE INDEX idx_book_to_status_status ON book_to_status (status_uuid);
CREATE INDEX idx_book_to_status_user ON book_to_status (user_id);
CREATE TABLE account (
  id TEXT PRIMARY KEY DEFAULT (uuid ()),
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_account_id TEXT NOT NULL,
  refresh_token TEXT,
  access_token TEXT,
  expires_at INTEGER,
  token_type TEXT,
  scope TEXT,
  id_token TEXT,
  session_state TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE
);
CREATE TRIGGER account_update_trigger AFTER
UPDATE ON account FOR EACH ROW BEGIN
UPDATE account
SET
  updated_at = CURRENT_TIMESTAMP
WHERE
  id = OLD.id;

END;
CREATE INDEX idx_account_user ON account (user_id);
CREATE TABLE session (
  id TEXT PRIMARY KEY DEFAULT (uuid ()),
  user_id TEXT NOT NULL,
  session_token TEXT NOT NULL UNIQUE,
  expires TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE
);
CREATE TRIGGER session_update_trigger AFTER
UPDATE ON session FOR EACH ROW BEGIN
UPDATE session
SET
  updated_at = CURRENT_TIMESTAMP
WHERE
  id = OLD.id;

END;
CREATE INDEX idx_session_user ON session (user_id);
CREATE TABLE "readaloud" (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  book_uuid TEXT NOT NULL REFERENCES book (uuid) ON DELETE CASCADE,
  filepath TEXT,
  status TEXT NOT NULL DEFAULT 'CREATED',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  missing INTEGER NOT NULL DEFAULT 0,
  current_stage TEXT,
  stage_progress INTEGER NOT NULL DEFAULT 0,
  queue_position INTEGER,
  restart_pending INTEGER,
  "cover_colors" text,
  "cover_blurhash" text,
  "manifest" jsonb,
  "page_count" integer,
  is_epub2 BOOLEAN NOT NULL DEFAULT FALSE,
  "duration" real,
  "file_size" integer,
  "fingerprint" text
, cover_image_uuid TEXT REFERENCES image (uuid) ON DELETE SET NULL, cover_origin TEXT NOT NULL DEFAULT 'unset', cover_extracted_from TEXT);
CREATE INDEX idx_readaloud_book ON readaloud (book_uuid);
CREATE TABLE ebook (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  book_uuid TEXT NOT NULL REFERENCES book (uuid) ON DELETE CASCADE,
  filepath TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  missing INTEGER NOT NULL DEFAULT 0,
  "cover_colors" text,
  "cover_blurhash" text,
  "manifest" jsonb,
  "page_count" integer,
  is_epub2 BOOLEAN NOT NULL DEFAULT FALSE,
  "file_size" integer,
  "fingerprint" text
, cover_image_uuid TEXT REFERENCES image (uuid) ON DELETE SET NULL, cover_origin TEXT NOT NULL DEFAULT 'unset', cover_extracted_from TEXT);
CREATE INDEX idx_ebook_book ON ebook (book_uuid);
CREATE TABLE audiobook (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  book_uuid TEXT NOT NULL REFERENCES book (uuid) ON DELETE CASCADE,
  filepath TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  missing INTEGER NOT NULL DEFAULT 0,
  "cover_colors" text,
  "cover_blurhash" text,
  "manifest" jsonb,
  "duration" real,
  "file_size" integer,
  "fingerprint" text
, cover_image_uuid TEXT REFERENCES image (uuid) ON DELETE SET NULL, cover_origin TEXT NOT NULL DEFAULT 'unset', cover_extracted_from TEXT);
CREATE INDEX idx_audiobook_book ON audiobook (book_uuid);
CREATE TABLE book_to_collection (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  collection_uuid TEXT NOT NULL,
  book_uuid TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE,
  FOREIGN KEY (collection_uuid) REFERENCES collection (uuid) ON DELETE CASCADE
);
CREATE INDEX idx_book_to_collection_book ON book_to_collection (book_uuid);
CREATE INDEX idx_book_to_collection_collection ON book_to_collection (collection_uuid);
CREATE UNIQUE INDEX idx_book_to_collection_unique ON book_to_collection (book_uuid, collection_uuid);
CREATE TABLE book_to_series (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  series_uuid TEXT NOT NULL,
  book_uuid TEXT NOT NULL,
  position REAL,
  featured BOOLEAN NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (series_uuid) REFERENCES "series" (uuid) ON DELETE CASCADE,
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE
);
CREATE INDEX idx_book_to_series_book ON book_to_series (book_uuid);
CREATE INDEX idx_book_to_series_series ON book_to_series (series_uuid);
CREATE UNIQUE INDEX idx_book_to_series_unique ON book_to_series (book_uuid, series_uuid);
CREATE TABLE book_to_tag (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  tag_uuid TEXT NOT NULL,
  book_uuid TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE,
  FOREIGN KEY (tag_uuid) REFERENCES "tag" (uuid) ON DELETE CASCADE
);
CREATE INDEX idx_book_to_tag_book ON book_to_tag (book_uuid);
CREATE INDEX idx_book_to_tag_tag ON book_to_tag (tag_uuid);
CREATE TABLE collection_to_user (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL,
  collection_uuid TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (collection_uuid) REFERENCES "collection" (uuid) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE
);
CREATE INDEX idx_collection_to_user_collection ON collection_to_user (collection_uuid);
CREATE INDEX idx_collection_to_user_user ON collection_to_user (user_id);
CREATE TABLE device_authorization (
  id TEXT PRIMARY KEY DEFAULT (uuid ()),
  device_code TEXT NOT NULL UNIQUE,
  user_code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  approved_by_user_id TEXT,
  interval_seconds INTEGER NOT NULL DEFAULT 5,
  expires_at TEXT NOT NULL,
  last_polled_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (approved_by_user_id) REFERENCES user (id) ON DELETE SET NULL
);
CREATE TRIGGER device_authorization_update_trigger AFTER
UPDATE ON device_authorization FOR EACH ROW BEGIN
UPDATE device_authorization
SET
  updated_at = CURRENT_TIMESTAMP
WHERE
  id = OLD.id;

END;
CREATE INDEX device_authorization_expires_at_idx ON device_authorization (expires_at);
CREATE TABLE import_rule (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  kind TEXT NOT NULL CHECK (kind IN ('watch', 'ignore')),
  path TEXT NOT NULL,
  import_mode TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  source text NOT NULL DEFAULT 'user' CHECK (
    source IN (
      'user',
      'import-relocate',
      'import-backup',
      'prevent-reimport'
    )
  ),
  book_uuid text DEFAULT NULL REFERENCES book (uuid) ON DELETE SET NULL,
  epub2_import_strategy TEXT DEFAULT NULL
);
CREATE UNIQUE INDEX idx_import_rule_path ON import_rule (path);
CREATE INDEX idx_import_rule_book_uuid ON import_rule (book_uuid);
CREATE TABLE user_book_rating (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL,
  book_uuid TEXT NOT NULL,
  rating REAL,
  review TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  dimensions TEXT,
  FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE,
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE,
  UNIQUE (user_id, book_uuid),
  CHECK (
    rating IS NOT NULL
    OR review IS NOT NULL
  )
);
CREATE INDEX idx_user_book_rating_book ON user_book_rating (book_uuid);
CREATE TABLE user_settings (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  value TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE,
  UNIQUE (user_id, name)
);
CREATE TABLE alignment_report (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  job_uuid TEXT REFERENCES job (uuid) ON DELETE SET NULL,
  book_uuid TEXT REFERENCES book (uuid) ON DELETE CASCADE,
  report TEXT,
  grade TEXT,
  score REAL,
  chapters INTEGER,
  missing_sentences INTEGER,
  muted_chapters INTEGER,
  failed_chapters INTEGER,
  unaligned_audio INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  overrides TEXT
, confidence real, sentence_coverage real, audio_coverage real);
CREATE INDEX idx_alignment_report_job ON alignment_report (job_uuid);
CREATE INDEX idx_alignment_report_book_created ON alignment_report (book_uuid, created_at DESC);
CREATE INDEX idx_identifier_book ON identifier (book_uuid);
CREATE INDEX idx_job_book_created ON job (book_uuid, created_at DESC);
CREATE INDEX idx_book_created_at ON book (created_at DESC);
CREATE TABLE image (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  sha256 TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  byte_size INTEGER NOT NULL,
  blurhash TEXT,
  colors TEXT,
  source_name TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_ebook_cover_image ON ebook (cover_image_uuid);
CREATE INDEX idx_audiobook_cover_image ON audiobook (cover_image_uuid);
CREATE INDEX idx_readaloud_cover_image ON readaloud (cover_image_uuid);
CREATE TABLE server_identity (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  server_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  private_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER server_identity_update_trigger AFTER
UPDATE ON server_identity FOR EACH ROW BEGIN
UPDATE server_identity
SET
  updated_at = CURRENT_TIMESTAMP
WHERE
  id = OLD.id;

END;
CREATE TABLE alignment_decision (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  book_uuid TEXT NOT NULL REFERENCES book (uuid) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('chapter', 'audio')),
  key TEXT NOT NULL,
  start_seconds REAL,
  end_seconds REAL,
  decision TEXT NOT NULL CHECK (decision IN ('excluded', 'included', 'approved')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_alignment_decision_book ON alignment_decision (book_uuid);
CREATE UNIQUE INDEX idx_alignment_decision_chapter ON alignment_decision (book_uuid, key)
WHERE
  kind = 'chapter';
CREATE TABLE progression (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL,
  book_uuid TEXT NOT NULL,
  format TEXT NOT NULL,
  title TEXT,
  modified TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  progression REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE,
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE,
  UNIQUE (format, user_id, book_uuid)
);
CREATE TABLE progression_reference (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  progression_uuid TEXT NOT NULL,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (progression_uuid) REFERENCES progression (uuid) ON DELETE CASCADE,
  UNIQUE (progression_uuid, kind)
);
CREATE TRIGGER progression_reference_update_trigger AFTER
UPDATE ON progression_reference FOR EACH ROW BEGIN
UPDATE progression_reference
SET
  updated_at = CURRENT_TIMESTAMP
WHERE
  uuid = OLD.uuid;

END;
CREATE INDEX idx_progression_book ON progression (book_uuid);
CREATE INDEX idx_progression_user_book ON progression (user_id, book_uuid);
CREATE TABLE progression_history (
    uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
    user_id TEXT NOT NULL,
    book_uuid TEXT NOT NULL,
    title TEXT,
    source_format TEXT,
    modified TEXT NOT NULL,
    device_id TEXT NOT NULL,
    device_name TEXT NOT NULL,
    progression REAL NOT NULL,
    char_ref TEXT,
    media_ref TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE,
    FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE,
    UNIQUE (book_uuid, user_id, modified)
);
CREATE TRIGGER progression_history_update_trigger AFTER
UPDATE ON progression_history FOR EACH ROW BEGIN
UPDATE progression_history
SET
  updated_at = CURRENT_TIMESTAMP
WHERE
  uuid = OLD.uuid;
END;
CREATE TABLE book_access (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  book_uuid TEXT NOT NULL REFERENCES book(uuid) ON DELETE CASCADE,
  PRIMARY KEY (user_id, book_uuid)
);
CREATE INDEX idx_book_access_book ON book_access (book_uuid);
CREATE VIEW book_access_view AS
SELECT user.id AS user_id, book.uuid AS book_uuid
FROM user CROSS JOIN book
WHERE
  NOT EXISTS (
    SELECT 1 FROM book_to_collection WHERE book_to_collection.book_uuid = book.uuid
  )
  OR EXISTS (
    SELECT 1 FROM book_to_collection
      JOIN collection ON collection.uuid = book_to_collection.collection_uuid
      WHERE book_to_collection.book_uuid = book.uuid
        AND collection.public = 1
  )
  OR EXISTS (
    SELECT 1 FROM book_to_collection
      JOIN collection_to_user ON collection_to_user.collection_uuid = book_to_collection.collection_uuid
      WHERE book_to_collection.book_uuid = book.uuid
        AND collection_to_user.user_id = user.id
  );
CREATE TRIGGER book_to_collection_access_insert
AFTER INSERT ON book_to_collection
BEGIN
  INSERT INTO book_access
    SELECT user_id, book_uuid FROM book_access_view
      WHERE book_uuid = NEW.book_uuid
    ON CONFLICT (user_id, book_uuid) DO NOTHING;

  DELETE FROM book_access
  WHERE book_uuid = NEW.book_uuid
    AND (user_id, book_uuid) NOT IN (
      SELECT user_id, book_uuid FROM book_access_view
        WHERE book_uuid = NEW.book_uuid
    );
END;
CREATE TRIGGER book_to_collection_access_delete
AFTER DELETE ON book_to_collection
BEGIN
  INSERT INTO book_access
    SELECT user_id, book_uuid FROM book_access_view
      WHERE book_uuid = OLD.book_uuid
    ON CONFLICT (user_id, book_uuid) DO NOTHING;

  DELETE FROM book_access
  WHERE book_uuid = OLD.book_uuid
    AND (user_id, book_uuid) NOT IN (
      SELECT user_id, book_uuid FROM book_access_view
        WHERE book_uuid = OLD.book_uuid
    );
END;
CREATE TRIGGER collection_to_user_access_insert
AFTER INSERT ON collection_to_user
BEGIN
  INSERT INTO book_access
    SELECT user_id, book_uuid FROM book_access_view
      WHERE user_id = NEW.user_id
        AND book_uuid IN (
          SELECT book_uuid FROM book_to_collection
            WHERE collection_uuid = NEW.collection_uuid
        )
    ON CONFLICT (user_id, book_uuid) DO NOTHING;
END;
CREATE TRIGGER collection_to_user_access_delete
AFTER DELETE ON collection_to_user
BEGIN
  DELETE FROM book_access
  WHERE user_id = OLD.user_id
    AND book_uuid IN (
      SELECT book_uuid FROM book_to_collection
        WHERE collection_uuid = OLD.collection_uuid
    )
    AND (user_id, book_uuid) NOT IN (
      SELECT user_id, book_uuid FROM book_access_view
        WHERE user_id = OLD.user_id
          AND book_uuid IN (
            SELECT book_uuid FROM book_to_collection
              WHERE collection_uuid = OLD.collection_uuid
          )
    );
END;
CREATE TRIGGER collection_access_update
AFTER UPDATE OF public ON collection
WHEN OLD.public IS NOT NEW.public
BEGIN
  INSERT INTO book_access
    SELECT user_id, book_uuid FROM book_access_view
      WHERE book_uuid IN (
        SELECT book_uuid FROM book_to_collection
          WHERE collection_uuid = NEW.uuid
      )
    ON CONFLICT (user_id, book_uuid) DO NOTHING;

  DELETE FROM book_access
  WHERE book_uuid IN (
      SELECT book_uuid FROM book_to_collection
        WHERE collection_uuid = NEW.uuid
    )
    AND (user_id, book_uuid) NOT IN (
      SELECT user_id, book_uuid FROM book_access_view
        WHERE book_uuid IN (
          SELECT book_uuid FROM book_to_collection
            WHERE collection_uuid = NEW.uuid
        )
    );
END;
CREATE TRIGGER book_access_insert
AFTER INSERT ON book
BEGIN
  INSERT INTO book_access
    SELECT user_id, book_uuid FROM book_access_view
      WHERE book_uuid = NEW.uuid
    ON CONFLICT (user_id, book_uuid) DO NOTHING;
END;
CREATE TRIGGER user_access_insert
AFTER INSERT ON user
BEGIN
  INSERT INTO book_access
    SELECT user_id, book_uuid FROM book_access_view
      WHERE user_id = NEW.id
    ON CONFLICT (user_id, book_uuid) DO NOTHING;
END;
CREATE TABLE event_log (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  token           TEXT    NOT NULL DEFAULT (lower(hex(randomblob(8)))),
  table_name      TEXT    NOT NULL,
  uuid            TEXT    NOT NULL,
  op              TEXT    NOT NULL,
  user_id         TEXT,
  book_uuid       TEXT,
  created_at      TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER book_event_update_trigger
AFTER UPDATE ON book
BEGIN
  UPDATE book
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('book', OLD.uuid, 'u', OLD.uuid);
END;
CREATE TRIGGER ebook_event_insert_trigger
AFTER INSERT ON ebook
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('ebook', NEW.uuid, 'i', NEW.book_uuid);
END;
CREATE TRIGGER ebook_event_update_trigger
AFTER UPDATE ON ebook
BEGIN
  UPDATE ebook
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('ebook', OLD.uuid, 'u', OLD.book_uuid);
END;
CREATE TRIGGER ebook_event_delete_trigger
AFTER DELETE ON ebook
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('ebook', OLD.uuid, 'd', OLD.book_uuid);
END;
CREATE TRIGGER audiobook_event_insert_trigger
AFTER INSERT ON audiobook
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('audiobook', NEW.uuid, 'i', NEW.book_uuid);
END;
CREATE TRIGGER audiobook_event_update_trigger
AFTER UPDATE ON audiobook
BEGIN
  UPDATE audiobook
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('audiobook', OLD.uuid, 'u', OLD.book_uuid);
END;
CREATE TRIGGER audiobook_event_delete_trigger
AFTER DELETE ON audiobook
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('audiobook', OLD.uuid, 'd', OLD.book_uuid);
END;
CREATE TRIGGER readaloud_event_insert_trigger
AFTER INSERT ON readaloud
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('readaloud', NEW.uuid, 'i', NEW.book_uuid);
END;
CREATE TRIGGER readaloud_event_update_trigger
AFTER UPDATE ON readaloud
BEGIN
  UPDATE readaloud
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('readaloud', OLD.uuid, 'u', OLD.book_uuid);
END;
CREATE TRIGGER readaloud_event_delete_trigger
AFTER DELETE ON readaloud
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('readaloud', OLD.uuid, 'd', OLD.book_uuid);
END;
CREATE TRIGGER creator_event_insert_trigger
AFTER INSERT ON creator
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('creator', NEW.uuid, 'i');
END;
CREATE TRIGGER creator_event_update_trigger
AFTER UPDATE ON creator
BEGIN
  UPDATE creator
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('creator', OLD.uuid, 'u');
END;
CREATE TRIGGER creator_event_delete_trigger
AFTER DELETE ON creator
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('creator', OLD.uuid, 'd');
END;
CREATE TRIGGER tag_event_insert_trigger
AFTER INSERT ON tag
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('tag', NEW.uuid, 'i');
END;
CREATE TRIGGER tag_event_update_trigger
AFTER UPDATE ON tag
BEGIN
  UPDATE tag
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('tag', OLD.uuid, 'u');
END;
CREATE TRIGGER tag_event_delete_trigger
AFTER DELETE ON tag
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('tag', OLD.uuid, 'd');
END;
CREATE TRIGGER series_event_insert_trigger
AFTER INSERT ON series
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('series', NEW.uuid, 'i');
END;
CREATE TRIGGER series_event_update_trigger
AFTER UPDATE ON series
BEGIN
  UPDATE series
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('series', OLD.uuid, 'u');
END;
CREATE TRIGGER series_event_delete_trigger
AFTER DELETE ON series
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('series', OLD.uuid, 'd');
END;
CREATE TRIGGER identifier_event_insert_trigger
AFTER INSERT ON identifier
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('identifier', NEW.uuid, 'i', NEW.book_uuid);
END;
CREATE TRIGGER identifier_event_update_trigger
AFTER UPDATE ON identifier
BEGIN
  UPDATE identifier
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('identifier', OLD.uuid, 'u', OLD.book_uuid);
END;
CREATE TRIGGER identifier_event_delete_trigger
AFTER DELETE ON identifier
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('identifier', OLD.uuid, 'd', OLD.book_uuid);
END;
CREATE TRIGGER identifier_type_event_insert_trigger
AFTER INSERT ON identifier_type
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('identifier_type', NEW.uuid, 'i');
END;
CREATE TRIGGER identifier_type_event_update_trigger
AFTER UPDATE ON identifier_type
BEGIN
  UPDATE identifier_type
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('identifier_type', OLD.uuid, 'u');
END;
CREATE TRIGGER identifier_type_event_delete_trigger
AFTER DELETE ON identifier_type
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('identifier_type', OLD.uuid, 'd');
END;
CREATE TRIGGER status_event_insert_trigger
AFTER INSERT ON status
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('status', NEW.uuid, 'i');
END;
CREATE TRIGGER status_event_update_trigger
AFTER UPDATE ON status
BEGIN
  UPDATE status
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('status', OLD.uuid, 'u');
END;
CREATE TRIGGER status_event_delete_trigger
AFTER DELETE ON status
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('status', OLD.uuid, 'd');
END;
CREATE TRIGGER collection_event_insert_trigger
AFTER INSERT ON collection
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('collection', NEW.uuid, 'i');
END;
CREATE TRIGGER collection_event_update_trigger
AFTER UPDATE ON collection
BEGIN
  UPDATE collection
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('collection', OLD.uuid, 'u');
END;
CREATE TRIGGER collection_event_delete_trigger
AFTER DELETE ON collection
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('collection', OLD.uuid, 'd');
END;
CREATE TRIGGER collection_unpublish_event_trigger
AFTER UPDATE OF public ON collection
WHEN OLD.public = 1 AND NEW.public = 0
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  -- Sentinel table name to indicate that a collection's
  -- public-ness has changed
  VALUES ('collection_access', NEW.uuid, 'd');
END;
CREATE TRIGGER collection_to_user_event_insert_trigger
AFTER INSERT ON collection_to_user
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('collection_to_user', NEW.uuid, 'i', NEW.user_id);
END;
CREATE TRIGGER collection_to_user_event_update_trigger
AFTER UPDATE ON collection_to_user
BEGIN
  UPDATE collection_to_user
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('collection_to_user', OLD.uuid, 'u', OLD.user_id);
END;
CREATE TRIGGER collection_to_user_event_delete_trigger
AFTER DELETE ON collection_to_user
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('collection_to_user', OLD.uuid, 'd', OLD.user_id);
END;
CREATE TRIGGER shelf_event_insert_trigger
AFTER INSERT ON shelf
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('shelf', NEW.uuid, 'i', NEW.user_id);
END;
CREATE TRIGGER shelf_event_update_trigger
AFTER UPDATE ON shelf
BEGIN
  UPDATE shelf
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('shelf', OLD.uuid, 'u', OLD.user_id);
END;
CREATE TRIGGER shelf_event_delete_trigger
AFTER DELETE ON shelf
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('shelf', OLD.uuid, 'd', OLD.user_id);
END;
CREATE TRIGGER home_section_event_insert_trigger
AFTER INSERT ON home_section
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('home_section', NEW.uuid, 'i', NEW.user_id);
END;
CREATE TRIGGER home_section_event_update_trigger
AFTER UPDATE ON home_section
BEGIN
  UPDATE home_section
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('home_section', OLD.uuid, 'u', OLD.user_id);
END;
CREATE TRIGGER home_section_event_delete_trigger
AFTER DELETE ON home_section
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('home_section', OLD.uuid, 'd', OLD.user_id);
END;
CREATE TRIGGER sidebar_group_event_insert_trigger
AFTER INSERT ON sidebar_group
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('sidebar_group', NEW.uuid, 'i', NEW.user_id);
END;
CREATE TRIGGER sidebar_group_event_update_trigger
AFTER UPDATE ON sidebar_group
BEGIN
  UPDATE sidebar_group
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('sidebar_group', OLD.uuid, 'u', OLD.user_id);
END;
CREATE TRIGGER sidebar_group_event_delete_trigger
AFTER DELETE ON sidebar_group
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('sidebar_group', OLD.uuid, 'd', OLD.user_id);
END;
CREATE TRIGGER sidebar_item_event_insert_trigger
AFTER INSERT ON sidebar_item
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('sidebar_item', NEW.uuid, 'i', NEW.user_id);
END;
CREATE TRIGGER sidebar_item_event_update_trigger
AFTER UPDATE ON sidebar_item
BEGIN
  UPDATE sidebar_item
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('sidebar_item', OLD.uuid, 'u', OLD.user_id);
END;
CREATE TRIGGER sidebar_item_event_delete_trigger
AFTER DELETE ON sidebar_item
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('sidebar_item', OLD.uuid, 'd', OLD.user_id);
END;
CREATE TRIGGER progression_event_insert_trigger
AFTER INSERT ON progression
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES ('progression', NEW.uuid, 'i', NEW.user_id, NEW.book_uuid);
END;
CREATE TRIGGER progression_event_update_trigger
AFTER UPDATE ON progression
BEGIN
  UPDATE progression
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES ('progression', OLD.uuid, 'u', OLD.user_id, OLD.book_uuid);
END;
CREATE TRIGGER progression_event_delete_trigger
AFTER DELETE ON progression
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES ('progression', OLD.uuid, 'd', OLD.user_id, OLD.book_uuid);
END;
CREATE TRIGGER user_book_rating_event_insert_trigger
AFTER INSERT ON user_book_rating
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES ('user_book_rating', NEW.uuid, 'i', NEW.user_id, NEW.book_uuid);
END;
CREATE TRIGGER user_book_rating_event_update_trigger
AFTER UPDATE ON user_book_rating
BEGIN
  UPDATE user_book_rating
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES ('user_book_rating', OLD.uuid, 'u', OLD.user_id, OLD.book_uuid);
END;
CREATE TRIGGER user_book_rating_event_delete_trigger
AFTER DELETE ON user_book_rating
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES ('user_book_rating', OLD.uuid, 'd', OLD.user_id, OLD.book_uuid);
END;
CREATE TRIGGER user_settings_event_insert_trigger
AFTER INSERT ON user_settings
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('user_settings', NEW.uuid, 'i', NEW.user_id);
END;
CREATE TRIGGER user_settings_event_update_trigger
AFTER UPDATE ON user_settings
BEGIN
  UPDATE user_settings
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('user_settings', OLD.uuid, 'u', OLD.user_id);
END;
CREATE TRIGGER user_settings_event_delete_trigger
AFTER DELETE ON user_settings
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES ('user_settings', OLD.uuid, 'd', OLD.user_id);
END;
CREATE TRIGGER external_data_event_insert_trigger
AFTER INSERT ON external_data
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES (
    'external_data',
    NEW.uuid,
    'i',
    (SELECT book_uuid FROM identifier WHERE uuid = NEW.identifier_uuid)
  );
END;
CREATE TRIGGER external_data_event_update_trigger
AFTER UPDATE ON external_data
BEGIN
  UPDATE external_data
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES (
    'external_data',
    OLD.uuid,
    'u',
    (SELECT book_uuid FROM identifier WHERE uuid = OLD.identifier_uuid)
  );
END;
CREATE TRIGGER external_data_event_delete_trigger
AFTER DELETE ON external_data
-- Skipped when the parent is already gone (FK cascade): the owner can't be
-- resolved, and clients delete children along with the parent.
WHEN EXISTS (SELECT 1 FROM identifier WHERE uuid = OLD.identifier_uuid)
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES (
    'external_data',
    OLD.uuid,
    'd',
    (SELECT book_uuid FROM identifier WHERE uuid = OLD.identifier_uuid)
  );
END;
CREATE TRIGGER image_event_insert_trigger
AFTER INSERT ON image
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('image', NEW.uuid, 'i');
END;
CREATE TRIGGER image_event_update_trigger
AFTER UPDATE ON image
BEGIN
  UPDATE image
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('image', OLD.uuid, 'u');
END;
CREATE TRIGGER image_event_delete_trigger
AFTER DELETE ON image
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('image', OLD.uuid, 'd');
END;
CREATE TRIGGER external_source_event_insert_trigger
AFTER INSERT ON external_source
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('external_source', NEW.uuid, 'i');
END;
CREATE TRIGGER external_source_event_update_trigger
AFTER UPDATE ON external_source
BEGIN
  UPDATE external_source
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('external_source', OLD.uuid, 'u');
END;
CREATE TRIGGER external_source_event_delete_trigger
AFTER DELETE ON external_source
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('external_source', OLD.uuid, 'd');
END;
CREATE TRIGGER book_to_creator_event_insert_trigger
AFTER INSERT ON book_to_creator
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('book_to_creator', NEW.uuid, 'i', NEW.book_uuid);
END;
CREATE TRIGGER book_to_creator_event_update_trigger
AFTER UPDATE ON book_to_creator
BEGIN
  UPDATE book_to_creator
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('book_to_creator', OLD.uuid, 'u', OLD.book_uuid);
END;
CREATE TRIGGER book_to_creator_event_delete_trigger
AFTER DELETE ON book_to_creator
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('book_to_creator', OLD.uuid, 'd', OLD.book_uuid);
END;
CREATE TRIGGER book_to_tag_event_insert_trigger
AFTER INSERT ON book_to_tag
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('book_to_tag', NEW.uuid, 'i', NEW.book_uuid);
END;
CREATE TRIGGER book_to_tag_event_update_trigger
AFTER UPDATE ON book_to_tag
BEGIN
  UPDATE book_to_tag
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('book_to_tag', OLD.uuid, 'u', OLD.book_uuid);
END;
CREATE TRIGGER book_to_tag_event_delete_trigger
AFTER DELETE ON book_to_tag
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('book_to_tag', OLD.uuid, 'd', OLD.book_uuid);
END;
CREATE TRIGGER book_to_series_event_insert_trigger
AFTER INSERT ON book_to_series
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('book_to_series', NEW.uuid, 'i', NEW.book_uuid);
END;
CREATE TRIGGER book_to_series_event_update_trigger
AFTER UPDATE ON book_to_series
BEGIN
  UPDATE book_to_series
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('book_to_series', OLD.uuid, 'u', OLD.book_uuid);
END;
CREATE TRIGGER book_to_series_event_delete_trigger
AFTER DELETE ON book_to_series
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('book_to_series', OLD.uuid, 'd', OLD.book_uuid);
END;
CREATE TRIGGER book_to_collection_event_insert_trigger
AFTER INSERT ON book_to_collection
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('book_to_collection', NEW.uuid, 'i', NEW.book_uuid);
END;
CREATE TRIGGER book_to_collection_event_update_trigger
AFTER UPDATE ON book_to_collection
BEGIN
  UPDATE book_to_collection
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('book_to_collection', OLD.uuid, 'u', OLD.book_uuid);
END;
CREATE TRIGGER book_to_collection_event_delete_trigger
AFTER DELETE ON book_to_collection
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('book_to_collection', OLD.uuid, 'd', OLD.book_uuid);
END;
CREATE TRIGGER book_to_status_event_insert_trigger
AFTER INSERT ON book_to_status
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES ('book_to_status', NEW.uuid, 'i', NEW.user_id, NEW.book_uuid);
END;
CREATE TRIGGER book_to_status_event_update_trigger
AFTER UPDATE ON book_to_status
BEGIN
  UPDATE book_to_status
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES ('book_to_status', OLD.uuid, 'u', OLD.user_id, OLD.book_uuid);
END;
CREATE TRIGGER book_to_status_event_delete_trigger
AFTER DELETE ON book_to_status
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES ('book_to_status', OLD.uuid, 'd', OLD.user_id, OLD.book_uuid);
END;
CREATE TRIGGER shelf_book_event_insert_trigger
AFTER INSERT ON shelf_book
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES (
    'shelf_book',
    NEW.uuid,
    'i',
    (SELECT user_id FROM shelf WHERE uuid = NEW.shelf_uuid),
    NEW.book_uuid
  );
END;
CREATE TRIGGER shelf_book_event_update_trigger
AFTER UPDATE ON shelf_book
BEGIN
  UPDATE shelf_book
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES (
    'shelf_book',
    OLD.uuid,
    'u',
    (SELECT user_id FROM shelf WHERE uuid = OLD.shelf_uuid),
    OLD.book_uuid
  );
END;
CREATE TRIGGER shelf_book_event_delete_trigger
AFTER DELETE ON shelf_book
-- Skipped when the parent is already gone (FK cascade): the owner can't be
-- resolved, and clients delete children along with the parent.
WHEN EXISTS (SELECT 1 FROM shelf WHERE uuid = OLD.shelf_uuid)
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES (
    'shelf_book',
    OLD.uuid,
    'd',
    (SELECT user_id FROM shelf WHERE uuid = OLD.shelf_uuid),
    OLD.book_uuid
  );
END;
CREATE TRIGGER shelf_filter_reference_event_insert_trigger
AFTER INSERT ON shelf_filter_reference
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES (
    'shelf_filter_reference',
    NEW.uuid,
    'i',
    (SELECT user_id FROM shelf WHERE uuid = NEW.shelf_uuid)
  );
END;
CREATE TRIGGER shelf_filter_reference_event_update_trigger
AFTER UPDATE ON shelf_filter_reference
BEGIN
  UPDATE shelf_filter_reference
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES (
    'shelf_filter_reference',
    OLD.uuid,
    'u',
    (SELECT user_id FROM shelf WHERE uuid = OLD.shelf_uuid)
  );
END;
CREATE TRIGGER shelf_filter_reference_event_delete_trigger
AFTER DELETE ON shelf_filter_reference
-- Skipped when the parent is already gone (FK cascade): the owner can't be
-- resolved, and clients delete children along with the parent.
WHEN EXISTS (SELECT 1 FROM shelf WHERE uuid = OLD.shelf_uuid)
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id)
  VALUES (
    'shelf_filter_reference',
    OLD.uuid,
    'd',
    (SELECT user_id FROM shelf WHERE uuid = OLD.shelf_uuid)
  );
END;
CREATE TRIGGER book_access_event_insert_trigger
AFTER INSERT ON book_access
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES ('book_access', NEW.book_uuid, 'i', NEW.user_id, NEW.book_uuid);
END;
CREATE TRIGGER book_access_event_delete_trigger
AFTER DELETE ON book_access
BEGIN
  INSERT INTO event_log (table_name, uuid, op, user_id, book_uuid)
  VALUES ('book_access', OLD.book_uuid, 'd', OLD.user_id, OLD.book_uuid);
END;
CREATE TRIGGER changelog_event_insert_trigger
AFTER INSERT ON changelog
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('changelog', NEW.uuid, 'i');
END;
CREATE TRIGGER changelog_event_update_trigger
AFTER UPDATE ON changelog
BEGIN
  UPDATE changelog
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('changelog', OLD.uuid, 'u');
END;
CREATE TRIGGER changelog_event_delete_trigger
AFTER DELETE ON changelog
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('changelog', OLD.uuid, 'd');
END;
CREATE TRIGGER job_event_insert_trigger
AFTER INSERT ON job
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('job', NEW.uuid, 'i', NEW.book_uuid);
END;
CREATE TRIGGER job_event_update_trigger
AFTER UPDATE ON job
BEGIN
  UPDATE job
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('job', OLD.uuid, 'u', OLD.book_uuid);
END;
CREATE TRIGGER job_event_delete_trigger
AFTER DELETE ON job
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('job', OLD.uuid, 'd', OLD.book_uuid);
END;
CREATE TRIGGER alignment_report_event_insert_trigger
AFTER INSERT ON alignment_report
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('alignment_report', NEW.uuid, 'i', NEW.book_uuid);
END;
CREATE TRIGGER alignment_report_event_update_trigger
AFTER UPDATE ON alignment_report
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('alignment_report', OLD.uuid, 'u', OLD.book_uuid);
END;
CREATE TRIGGER alignment_report_event_delete_trigger
AFTER DELETE ON alignment_report
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('alignment_report', OLD.uuid, 'd', OLD.book_uuid);
END;
CREATE TRIGGER alignment_decision_event_insert_trigger
AFTER INSERT ON alignment_decision
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('alignment_decision', NEW.uuid, 'i', NEW.book_uuid);
END;
CREATE TRIGGER alignment_decision_event_update_trigger
AFTER UPDATE ON alignment_decision
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('alignment_decision', OLD.uuid, 'u', OLD.book_uuid);
END;
CREATE TRIGGER alignment_decision_event_delete_trigger
AFTER DELETE ON alignment_decision
BEGIN
  INSERT INTO event_log (table_name, uuid, op, book_uuid)
  VALUES ('alignment_decision', OLD.uuid, 'd', OLD.book_uuid);
END;
CREATE TRIGGER settings_event_insert_trigger
AFTER INSERT ON settings
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('settings', NEW.uuid, 'i');
END;
CREATE TRIGGER settings_event_update_trigger
AFTER UPDATE ON settings
BEGIN
  UPDATE settings
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('settings', OLD.uuid, 'u');
END;
CREATE TRIGGER settings_event_delete_trigger
AFTER DELETE ON settings
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('settings', OLD.uuid, 'd');
END;
CREATE TRIGGER user_event_insert_trigger
AFTER INSERT ON user
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('user', NEW.id, 'i');
END;
CREATE TRIGGER user_event_update_trigger
AFTER UPDATE ON user
BEGIN
  UPDATE user
  SET updated_at = CURRENT_TIMESTAMP
  WHERE id = OLD.id;

  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('user', OLD.id, 'u');
END;
CREATE TRIGGER user_event_delete_trigger
AFTER DELETE ON user
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('user', OLD.id, 'd');
END;
CREATE TRIGGER user_permission_event_insert_trigger
AFTER INSERT ON user_permission
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('user_permission', NEW.uuid, 'i');
END;
CREATE TRIGGER user_permission_event_update_trigger
AFTER UPDATE ON user_permission
BEGIN
  UPDATE user_permission
  SET updated_at = CURRENT_TIMESTAMP,
    epoch = epoch + 1
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('user_permission', OLD.uuid, 'u');
END;
CREATE TRIGGER user_permission_event_delete_trigger
AFTER DELETE ON user_permission
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('user_permission', OLD.uuid, 'd');
END;
CREATE TRIGGER import_rule_event_insert_trigger
AFTER INSERT ON import_rule
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('import_rule', NEW.uuid, 'i');
END;
CREATE TRIGGER import_rule_event_update_trigger
AFTER UPDATE ON import_rule
BEGIN
  UPDATE import_rule
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.uuid;

  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('import_rule', OLD.uuid, 'u');
END;
CREATE TRIGGER import_rule_event_delete_trigger
AFTER DELETE ON import_rule
BEGIN
  INSERT INTO event_log (table_name, uuid, op)
  VALUES ('import_rule', OLD.uuid, 'd');
END;
CREATE TRIGGER import_rule_membership_insert_trigger
AFTER INSERT ON import_rule_to_collection
BEGIN
  UPDATE import_rule
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = NEW.import_rule_uuid;
END;
CREATE TRIGGER import_rule_membership_delete_trigger
AFTER DELETE ON import_rule_to_collection
BEGIN
  UPDATE import_rule
  SET updated_at = CURRENT_TIMESTAMP
  WHERE uuid = OLD.import_rule_uuid;
END;
CREATE TABLE api_token (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_start TEXT NOT NULL,
  scope TEXT,
  last_used_at TEXT,
  expires_at TEXT,
  idle_timeout_days INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE
);
CREATE TRIGGER api_token_update_trigger AFTER
UPDATE ON api_token FOR EACH ROW BEGIN
UPDATE api_token
SET
  updated_at = CURRENT_TIMESTAMP
WHERE
  uuid = OLD.uuid;

END;
CREATE INDEX idx_api_token_user ON api_token (user_id);
CREATE UNIQUE INDEX idx_job_one_active_per_book ON job (book_uuid, type)
WHERE
  status IN ('QUEUED', 'RUNNING', 'PAUSED');
CREATE TABLE book_request (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  input TEXT NOT NULL,
  chosen_work TEXT NOT NULL,
  -- Reserved when the request is created, before the book exists, so every
  -- retry of an import creates or finds this one book.
  book_uuid TEXT NOT NULL,
  collection_uuid TEXT NOT NULL REFERENCES collection (uuid),
  ebook_status TEXT NOT NULL DEFAULT 'none',
  ebook_release TEXT,
  ebook_infohash TEXT,
  ebook_progress REAL NOT NULL DEFAULT 0,
  ebook_bytes_done INTEGER NOT NULL DEFAULT 0,
  ebook_progress_at INTEGER,
  ebook_added_at INTEGER,
  ebook_reused INTEGER NOT NULL DEFAULT 0,
  ebook_error TEXT,
  audio_status TEXT NOT NULL DEFAULT 'none',
  audio_release TEXT,
  audio_infohash TEXT,
  audio_progress REAL NOT NULL DEFAULT 0,
  audio_bytes_done INTEGER NOT NULL DEFAULT 0,
  audio_progress_at INTEGER,
  audio_added_at INTEGER,
  audio_reused INTEGER NOT NULL DEFAULT 0,
  audio_error TEXT,
  align_job_uuid TEXT,
  align_status TEXT NOT NULL DEFAULT 'none',
  notified TEXT NOT NULL DEFAULT '[]',
  closed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
, ebook_replacement_retry_at INTEGER, audio_replacement_retry_at INTEGER, hidden_from_home_at TEXT);
CREATE INDEX idx_book_request_user ON book_request (user_id, created_at);
CREATE INDEX idx_book_request_open ON book_request (closed_at);
CREATE INDEX idx_book_request_book ON book_request (book_uuid);
CREATE TRIGGER book_request_update_trigger AFTER
UPDATE ON book_request FOR EACH ROW BEGIN
UPDATE book_request
SET
  updated_at = CURRENT_TIMESTAMP
WHERE
  uuid = OLD.uuid;

END;
CREATE TABLE book_request_event (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  request_uuid TEXT NOT NULL REFERENCES book_request (uuid) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_book_request_event_request ON book_request_event (request_uuid, created_at);
CREATE TABLE user_device (
  install_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  push_token TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
, app_server_uuid TEXT);
CREATE INDEX idx_user_device_user ON user_device (user_id);
CREATE TRIGGER user_device_update_trigger AFTER
UPDATE ON user_device FOR EACH ROW BEGIN
UPDATE user_device
SET
  updated_at = CURRENT_TIMESTAMP
WHERE
  install_id = OLD.install_id;

END;
CREATE TABLE history_import_job (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  total INTEGER NOT NULL DEFAULT 0,
  processed INTEGER NOT NULL DEFAULT 0,
  matched INTEGER NOT NULL DEFAULT 0,
  unmatched INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TEXT
);
CREATE INDEX idx_history_import_job_user ON history_import_job (user_id, created_at);
CREATE TABLE reading_history_item (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  job_uuid TEXT REFERENCES history_import_job (uuid) ON DELETE SET NULL,
  title TEXT NOT NULL,
  authors TEXT NOT NULL DEFAULT '[]',
  narrators TEXT NOT NULL DEFAULT '[]',
  series TEXT,
  isbn13 TEXT,
  isbn10 TEXT,
  asin TEXT,
  status TEXT NOT NULL,
  -- 1 when the reader said so (a shelf, a rating, a finished flag); 0 when
  -- estimated (Audible percent, Kindle reading time).
  explicit INTEGER NOT NULL DEFAULT 1,
  rating REAL,
  started_at TEXT,
  finished_at TEXT,
  added_at TEXT,
  progress REAL,
  read_count INTEGER,
  shelves TEXT NOT NULL DEFAULT '[]',
  pages INTEGER,
  runtime_minutes INTEGER,
  published_year INTEGER,
  -- Kindle only: time spent reading and pages turned, to estimate "read".
  reading_minutes INTEGER,
  page_flips INTEGER,
  match_status TEXT NOT NULL DEFAULT 'pending',
  work TEXT,
  matched_by TEXT,
  book_uuid TEXT REFERENCES book (uuid) ON DELETE SET NULL,
  imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, source, source_id)
);
CREATE INDEX idx_reading_history_item_user ON reading_history_item (user_id, match_status);
CREATE INDEX idx_reading_history_item_job ON reading_history_item (job_uuid, match_status);
CREATE TABLE reader_profile (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  profile TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  built_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE recommendation_reader (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  prefs TEXT NOT NULL DEFAULT '{}',
  -- A book changed to Read waits here; the anchored round starts when the
  -- window closes with exactly one such book in it.
  finish_book_uuid TEXT,
  finish_count INTEGER NOT NULL DEFAULT 0,
  finish_due_at TEXT,
  last_weekly_at TEXT,
  series_checked_at TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE recommendation_round (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  trigger TEXT NOT NULL,
  kind TEXT NOT NULL,
  input TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'running',
  stage TEXT,
  model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cost_microusd INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TEXT
);
CREATE INDEX idx_recommendation_round_user ON recommendation_round (user_id, created_at);
CREATE TABLE recommendation (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  round_uuid TEXT NOT NULL REFERENCES recommendation_round (uuid) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  work_key TEXT NOT NULL,
  -- Normalized main title and first author, to recognize the same book
  -- under another catalog id.
  work_identity TEXT NOT NULL,
  work TEXT NOT NULL,
  section TEXT NOT NULL,
  rank INTEGER NOT NULL,
  fit_score REAL,
  adjusted_score REAL,
  pill TEXT,
  label TEXT,
  note TEXT,
  reason TEXT NOT NULL,
  why TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '[]',
  series TEXT,
  anchor_title TEXT,
  state TEXT NOT NULL DEFAULT 'new',
  state_reason TEXT,
  state_at TEXT,
  rested_until TEXT,
  request_uuid TEXT REFERENCES book_request (uuid) ON DELETE SET NULL,
  notified_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
, available_format TEXT CHECK (available_format IN ('ebook', 'audio')));
CREATE INDEX idx_recommendation_round ON recommendation (round_uuid, rank);
CREATE INDEX idx_recommendation_user_work ON recommendation (user_id, work_identity);
CREATE TABLE catalog_cache (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
CREATE TABLE helper_turn (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  cost_microusd INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_helper_turn_created_at ON helper_turn (created_at);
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
CREATE TABLE series_catalog_summary (
  series_uuid TEXT PRIMARY KEY NOT NULL REFERENCES series (uuid) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('found', 'not_found')),
  checked_at TEXT NOT NULL,
  books TEXT NOT NULL,
  title_matches TEXT NOT NULL
);
CREATE TABLE series_automation (
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  series_uuid TEXT NOT NULL REFERENCES series (uuid) ON DELETE CASCADE,
  keep_next_ready INTEGER NOT NULL DEFAULT 0,
  get_new_releases INTEGER NOT NULL DEFAULT 0,
  releases_checked_at TEXT NOT NULL,
  PRIMARY KEY (user_id, series_uuid)
);
CREATE INDEX idx_series_automation_series ON series_automation (series_uuid);
CREATE TABLE book_request_download (
  request_uuid TEXT NOT NULL REFERENCES book_request (uuid) ON DELETE CASCADE,
  format TEXT NOT NULL CHECK (format IN ('ebook', 'audio')),
  infohash TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  reused INTEGER NOT NULL DEFAULT 0,
  release TEXT NOT NULL
);
CREATE INDEX idx_book_request_download_request ON book_request_download (request_uuid, format);
CREATE INDEX idx_book_request_download_hash ON book_request_download (infohash);
CREATE INDEX idx_book_request_download_added ON book_request_download (added_at);
CREATE TABLE book_catalog_rating (
  book_uuid TEXT PRIMARY KEY NOT NULL REFERENCES book (uuid) ON DELETE CASCADE,
  asin TEXT,
  rating TEXT,
  checked_at INTEGER NOT NULL
);
CREATE TABLE home_hidden_sync (
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  book_uuid TEXT NOT NULL REFERENCES book (uuid) ON DELETE CASCADE,
  job_uuid TEXT,
  hidden_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, book_uuid)
);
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