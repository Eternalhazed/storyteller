-- Waiting formats already have a chosen release and infohash. Make them eligible
-- for the normal download pass without changing either choice or reopening a
-- dismissed request. Format statuses are validated in the app, not by a CHECK
-- constraint, so there is no need to rebuild the table.
UPDATE book_request
SET
  ebook_status = CASE WHEN ebook_status = 'waiting' THEN 'downloading' ELSE ebook_status END,
  audio_status = CASE WHEN audio_status = 'waiting' THEN 'downloading' ELSE audio_status END
WHERE ebook_status = 'waiting' OR audio_status = 'waiting';
