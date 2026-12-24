ALTER TABLE memory_cards ADD COLUMN due_at INTEGER;
ALTER TABLE memory_cards ADD COLUMN remind_window_start INTEGER;
ALTER TABLE memory_cards ADD COLUMN remind_window_end INTEGER;
ALTER TABLE memory_cards ADD COLUMN resolution_state TEXT NOT NULL DEFAULT 'open'
    CHECK(resolution_state IN ('open','mentioned','done','expired'));

UPDATE memory_cards SET due_at=event_at,
    remind_window_start=event_at-129600000,
    remind_window_end=event_at+21600000,
    resolution_state=CASE WHEN state='active' THEN 'open' ELSE 'done' END
WHERE kind IN ('commitment','event') AND event_at IS NOT NULL AND event_at>created_at;

CREATE INDEX IF NOT EXISTS idx_cards_prospective
    ON memory_cards(scope,state,resolution_state,due_at) WHERE due_at IS NOT NULL;
