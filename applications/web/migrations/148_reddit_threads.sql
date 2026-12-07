-- Optional Reddit thread search for the Reading helper. Off until a key is set.
INSERT
OR IGNORE INTO settings (name, value)
VALUES
  ('fetchlayerApiKey', 'null');
