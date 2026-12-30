-- The equality prefix lets SQLite choose the ordered scan even before
-- ANALYZE, when it otherwise prefers idx_moments_deleted_at and a sort.
CREATE INDEX idx_moments_feed ON moments(deleted_at, timestamp DESC, id DESC)
    WHERE deleted_at IS NULL;
CREATE INDEX idx_moments_archive_feed ON moments(archive_id, deleted_at, timestamp DESC, id DESC)
    WHERE deleted_at IS NULL;
