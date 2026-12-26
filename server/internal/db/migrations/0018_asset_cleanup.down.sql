DROP TABLE draft_assets;
ALTER TABLE assets DROP COLUMN unused_since;
DELETE FROM settings WHERE key='asset_grace_days';
