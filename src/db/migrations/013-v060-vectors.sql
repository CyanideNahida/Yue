CREATE TABLE IF NOT EXISTS memory_vectors (
    scope TEXT NOT NULL CHECK(scope != 'private_diary'),
    kind TEXT NOT NULL CHECK(kind IN ('card','episode','message')),
    target_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    dims INTEGER NOT NULL CHECK(dims > 0 AND dims <= 4096),
    content_hash TEXT NOT NULL,
    scale REAL NOT NULL CHECK(scale >= 0),
    vec_int8 BLOB NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(scope, kind, target_id, model_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_memory_vectors_scope_model_kind
ON memory_vectors(scope, model_id, kind);
