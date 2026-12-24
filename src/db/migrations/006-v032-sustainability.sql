CREATE TABLE IF NOT EXISTS episode_rollups(
 id TEXT PRIMARY KEY,scope TEXT NOT NULL,thread_id TEXT NOT NULL,level INTEGER CHECK(level IN(2,3)),
 period_start INTEGER,period_end INTEGER,body TEXT NOT NULL,estimated_tokens INTEGER,source_count INTEGER,
 source_revision TEXT,created_at INTEGER,state TEXT CHECK(state IN('active','invalidated')));
CREATE TABLE IF NOT EXISTS episode_rollup_sources(
 rollup_id TEXT REFERENCES episode_rollups(id),source_kind TEXT,source_id TEXT,source_revision TEXT,
 PRIMARY KEY(rollup_id,source_kind,source_id));
CREATE INDEX IF NOT EXISTS rollup_origin ON episode_rollup_sources(source_kind,source_id);
CREATE TABLE IF NOT EXISTS segment_episode(segment_id TEXT PRIMARY KEY,episode_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS invalid_episodes(id TEXT PRIMARY KEY);
CREATE TRIGGER IF NOT EXISTS removed_episode AFTER DELETE ON episodes WHEN old.kind='conversation' BEGIN
 INSERT OR IGNORE INTO invalid_episodes VALUES(old.id);
 DELETE FROM search_docs WHERE kind='episode' AND target_id=old.id AND scope=old.scope;
END;
CREATE TRIGGER IF NOT EXISTS invalid_source AFTER INSERT ON invalid_episodes BEGIN
 UPDATE episode_rollups SET state='invalidated' WHERE id IN
 (WITH RECURSIVE affected(id) AS (
 SELECT rollup_id FROM episode_rollup_sources WHERE source_kind='episode' AND source_id=new.id
 UNION SELECT s.rollup_id FROM episode_rollup_sources s JOIN affected a ON s.source_kind='rollup' AND s.source_id=a.id)
 SELECT id FROM affected);
END;
CREATE TABLE IF NOT EXISTS context_samples(sample_key TEXT PRIMARY KEY,scope TEXT,thread_id TEXT,provider TEXT,model TEXT,
 estimated_tokens INTEGER,measured_tokens INTEGER,prefix_count INTEGER,updated_at INTEGER);
CREATE TABLE IF NOT EXISTS cache_events(id TEXT PRIMARY KEY,scope TEXT,thread_id TEXT,at INTEGER,model TEXT,purpose TEXT,
 prefix_hash TEXT,prev_prefix_hash TEXT,change_reason TEXT,input_tokens INTEGER,cached_tokens INTEGER,hit_rate REAL,
 provider TEXT,through_seq INTEGER,turn_id TEXT);
CREATE TABLE IF NOT EXISTS card_conflicts(card_id TEXT PRIMARY KEY REFERENCES memory_cards(id) ON DELETE CASCADE,
 old_id TEXT REFERENCES memory_cards(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS episode_origin ON episodes(scope,thread_id,content_hash);
