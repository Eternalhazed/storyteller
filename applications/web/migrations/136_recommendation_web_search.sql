-- Optional web search for recommendation rounds. Off until a key is set.
INSERT
OR IGNORE INTO settings (name, value)
VALUES
  ('parallelApiKey', 'null');
