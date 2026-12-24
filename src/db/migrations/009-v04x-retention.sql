ALTER TABLE memory_cards ADD COLUMN importance_tier TEXT NOT NULL DEFAULT 'normal'
    CHECK(importance_tier IN ('core','normal','ephemeral'));
ALTER TABLE memory_cards ADD COLUMN stability_days REAL NOT NULL DEFAULT 30 CHECK(stability_days > 0);
ALTER TABLE memory_cards ADD COLUMN last_reinforced_at INTEGER;
ALTER TABLE memory_cards ADD COLUMN reinforce_count INTEGER NOT NULL DEFAULT 0 CHECK(reinforce_count >= 0);

UPDATE memory_cards SET
    last_reinforced_at = coalesce(last_mention_at,created_at),
    importance_tier = CASE
        WHEN kind='persona' OR pinned=1 OR (kind IN ('fact','preference') AND importance>=0.75) THEN 'core'
        WHEN kind IN ('other','feeling') AND pinned=0 AND importance<0.45 THEN 'ephemeral'
        ELSE 'normal' END;
UPDATE memory_cards SET stability_days = CASE importance_tier
    WHEN 'core' THEN 365 WHEN 'ephemeral' THEN 10
    ELSE CASE kind
        WHEN 'fact' THEN 180 WHEN 'preference' THEN 120 WHEN 'commitment' THEN 90
        WHEN 'event' THEN 21 WHEN 'other' THEN 14 WHEN 'feeling' THEN 10 ELSE 30 END
    END;
