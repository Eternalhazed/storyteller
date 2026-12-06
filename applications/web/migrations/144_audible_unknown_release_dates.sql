-- Audible dates a product it has no release date for 2200-01-01. Catalog data
-- cached before that was read as unknown marked old books unreleased. Audible
-- cache keys moved to v3, so drop the v2 rows, and clear the placeholder from
-- stored series listings so they need no catalog refresh to count those books.
DELETE FROM catalog_cache
WHERE key LIKE 'audible:%:v2:%';

UPDATE series_catalog_summary
SET books = (
  SELECT json_group_array(
    CASE
      WHEN json_extract(entry.value, '$.releaseDate') >= '2200-01-01'
        THEN json_set(entry.value, '$.releaseDate', NULL, '$.released', json('true'))
      ELSE json(entry.value)
    END
    ORDER BY entry.key
  )
  FROM json_each(series_catalog_summary.books) AS entry
)
WHERE EXISTS (
  SELECT 1
  FROM json_each(series_catalog_summary.books) AS entry
  WHERE json_extract(entry.value, '$.releaseDate') >= '2200-01-01'
);
