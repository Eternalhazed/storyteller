-- Series summaries are derived; the old maps mixed title and position matches.
ALTER TABLE series_catalog_summary RENAME COLUMN copies TO title_matches;
DELETE FROM series_catalog_summary;

ALTER TABLE book_request ADD COLUMN ebook_replacement_retry_at INTEGER;
ALTER TABLE book_request ADD COLUMN audio_replacement_retry_at INTEGER;
