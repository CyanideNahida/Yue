INSERT OR IGNORE INTO segment_episode(segment_id,episode_id)
SELECT s.id,e.id FROM segments s JOIN episodes e ON e.scope=s.scope AND e.thread_id=s.thread_id
 AND e.content_hash=s.content_hash AND e.kind='conversation'
WHERE s.kind='episode' AND NOT EXISTS(SELECT 1 FROM episode_rollups WHERE id=s.id)
 AND NOT EXISTS(SELECT 1 FROM segment_episode WHERE segment_id=s.id)
ORDER BY s.id,abs(e.created_at-s.created_at),e.id;
CREATE TABLE IF NOT EXISTS prefix_samples(
 sample_key TEXT PRIMARY KEY REFERENCES context_samples(sample_key) ON DELETE CASCADE,
 prefix_tokens INTEGER NOT NULL,tail_tokens INTEGER NOT NULL,ratio REAL NOT NULL);
