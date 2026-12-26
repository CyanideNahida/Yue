ALTER TABLE memory_cards ADD COLUMN salience TEXT NOT NULL DEFAULT 'routine'
    CHECK(salience IN ('milestone','high_warmth','care','routine'));
-- TTL
ALTER TABLE memory_cards ADD COLUMN ttl_kind TEXT NOT NULL DEFAULT 'permanent'
    CHECK(ttl_kind IN ('permanent','seasonal_30d','transient_3d'));
-- Index
CREATE INDEX IF NOT EXISTS idx_cards_salience
    ON memory_cards(scope,state,salience,created_at DESC);
