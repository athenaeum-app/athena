-- These partial indexes store only a constant and the rowid. Walking in
-- rowid order keeps body reads local even when many rows contain Embeds.
CREATE INDEX idx_moments_embed_sources ON moments(1)
    WHERE deleted_at IS NULL AND (instr(content, '[[')>0 OR instr(content, '::')>0);
CREATE INDEX idx_chat_embed_sources ON chat_messages(1)
    WHERE deleted_at IS NULL AND (instr(content, '[[')>0 OR instr(content, '::')>0);
