CREATE TABLE IF NOT EXISTS memory_entities (
    entity_id TEXT PRIMARY KEY,
    scope TEXT NOT NULL REFERENCES scopes(id) CHECK(scope != 'private_diary'),
    canonical_name TEXT NOT NULL,
    entity_type TEXT NOT NULL CHECK(entity_type IN ('person','place','event','topic','other')),
    aliases_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(aliases_json) AND json_type(aliases_json)='array'),
    updated_at INTEGER NOT NULL,
    UNIQUE(scope, canonical_name)
) STRICT;
CREATE TABLE IF NOT EXISTS memory_entity_links (
    entity_id TEXT NOT NULL REFERENCES memory_entities(entity_id) ON DELETE CASCADE,
    card_id TEXT NOT NULL REFERENCES memory_cards(id) ON DELETE CASCADE,
    scope TEXT NOT NULL REFERENCES scopes(id) CHECK(scope != 'private_diary'),
    relation_hint TEXT NOT NULL DEFAULT '',
    weight REAL NOT NULL DEFAULT 1.0 CHECK(weight > 0),
    created_at INTEGER NOT NULL,
    PRIMARY KEY(entity_id, card_id)
) STRICT;
CREATE INDEX IF NOT EXISTS idx_entity_card ON memory_entity_links(scope,card_id);
CREATE INDEX IF NOT EXISTS idx_entity_degree ON memory_entity_links(scope,entity_id,created_at);
CREATE INDEX IF NOT EXISTS idx_entity_delete ON memory_entity_links(card_id);

CREATE TRIGGER IF NOT EXISTS memory_cards_entity_invalidate AFTER UPDATE OF state ON memory_cards
WHEN new.state != 'active' BEGIN
    DELETE FROM memory_entity_links WHERE card_id = new.id;
END;
CREATE TRIGGER IF NOT EXISTS entity_scope_guard BEFORE INSERT ON memory_entity_links
WHEN NOT EXISTS (SELECT 1 FROM memory_cards c JOIN memory_entities e ON e.scope=c.scope
    JOIN scopes s ON s.id=c.scope WHERE c.id=new.card_id AND e.entity_id=new.entity_id
    AND c.scope=new.scope AND c.state='active' AND s.kind IN ('owner','group','public'))
BEGIN SELECT RAISE(ABORT,'INVALID_ENTITY_SCOPE'); END;

CREATE INDEX IF NOT EXISTS idx_messages_scope_thread_time ON messages(scope, thread_id, occurred_at, seq);
CREATE INDEX IF NOT EXISTS idx_episodes_scope_kind_time ON episodes(scope, kind, started_at, created_at);
CREATE INDEX IF NOT EXISTS idx_cards_scope_state_event ON memory_cards(scope, state, event_at, created_at);
CREATE INDEX IF NOT EXISTS idx_rollups_scope_thread_time ON episode_rollups(scope,thread_id,state,period_start);
CREATE INDEX IF NOT EXISTS idx_cards_entity_pending ON memory_cards(scope,created_at) WHERE entity_pending=1 AND state='active';
