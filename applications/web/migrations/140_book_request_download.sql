-- Retain downloads that were added before another release took their place.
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
