ALTER TABLE assets ADD COLUMN unused_since INTEGER;
INSERT OR IGNORE INTO settings(key,value) VALUES ('asset_grace_days','7');

CREATE TABLE draft_assets (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE RESTRICT,
    PRIMARY KEY (user_id, device_id, asset_id)
);
CREATE INDEX idx_draft_assets_asset ON draft_assets(asset_id);
