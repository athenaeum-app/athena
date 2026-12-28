-- A daily list may optionally run on one weekday. NULL preserves the existing
-- every-day schedule.
ALTER TABLE todo_lists ADD COLUMN weekday INTEGER;

