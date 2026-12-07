-- The one format a release search found for a recommendation when the other
-- had no usable release, so its card can say "Audiobook available · no EPUB
-- yet". NULL when both were found, or before anyone searched.
ALTER TABLE recommendation
ADD COLUMN available_format TEXT CHECK (available_format IN ('ebook', 'audio'));
