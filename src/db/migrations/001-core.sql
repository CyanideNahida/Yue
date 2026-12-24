CREATE TABLE scopes (
  id TEXT PRIMARY KEY,
  brain_id TEXT NOT NULL DEFAULT 'yue',
  kind TEXT NOT NULL CHECK (
    kind IN ('owner','private_diary','group','public','quarantine')
  ),
  principal_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL REFERENCES scopes(id),
  channel TEXT NOT NULL CHECK (
    channel IN ('desktop','qq','import')
  ),
  external_key TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(id, scope),
  UNIQUE(channel, scope, external_key)
) STRICT;

CREATE TABLE kv (
  scope TEXT NOT NULL REFERENCES scopes(id),
  key TEXT NOT NULL,
  value_json TEXT NOT NULL CHECK(json_valid(value_json)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(scope, key)
) STRICT;

CREATE TABLE import_runs (
  id TEXT PRIMARY KEY,
  manifest_hash TEXT NOT NULL,
  importer_version TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL CHECK (
    status IN ('running','verified','failed')
  ),
  report_json TEXT CHECK (
    report_json IS NULL OR json_valid(report_json)
  )
) STRICT;

CREATE TABLE source_files (
  id TEXT PRIMARY KEY,
  source_name TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
  byte_length INTEGER NOT NULL CHECK(byte_length >= 0),
  encoding TEXT NOT NULL,
  raw_bytes BLOB NOT NULL,
  UNIQUE(source_name, relative_path, sha256),
  CHECK(length(raw_bytes) = byte_length)
) STRICT;

CREATE TABLE import_files (
  run_id TEXT NOT NULL REFERENCES import_runs(id),
  file_id TEXT NOT NULL REFERENCES source_files(id),
  PRIMARY KEY(run_id, file_id)
) STRICT;

CREATE TABLE source_records (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES source_files(id),
  scope TEXT NOT NULL REFERENCES scopes(id),
  locator TEXT NOT NULL,
  kind TEXT NOT NULL,
  raw_json TEXT CHECK(raw_json IS NULL OR json_valid(raw_json)),
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('mapped','duplicate','quarantined','preserved')
  ),
  issue_code TEXT,
  UNIQUE(file_id, locator)
) STRICT;

CREATE INDEX idx_source_records_kind
ON source_records(kind, status);

CREATE TABLE source_links (
  record_id TEXT NOT NULL REFERENCES source_records(id),
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  PRIMARY KEY(record_id, target_kind, target_id)
) STRICT;

CREATE TABLE messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL REFERENCES scopes(id),
  thread_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (
    channel IN ('desktop','qq','import')
  ),
  role TEXT NOT NULL CHECK (
    role IN ('user','assistant','system','tool','unknown')
  ),
  sender_raw TEXT,
  external_id TEXT,
  source_key TEXT NOT NULL,
  turn_id TEXT,
  body TEXT NOT NULL,
  media_json TEXT NOT NULL DEFAULT '[]'
    CHECK(json_valid(media_json)
      AND json_type(media_json) = 'array'),
  occurred_at INTEGER NOT NULL CHECK(occurred_at >= 0),
  received_at INTEGER NOT NULL CHECK(received_at >= 0),
  metadata_json TEXT NOT NULL DEFAULT '{}'
    CHECK(json_valid(metadata_json)),
  FOREIGN KEY(thread_id, scope)
    REFERENCES threads(id, scope),
  UNIQUE(channel, scope, source_key),
  UNIQUE(id, scope)
) STRICT;

CREATE INDEX idx_messages_timeline
ON messages(scope, occurred_at, seq);

CREATE INDEX idx_messages_thread
ON messages(thread_id, seq);

CREATE INDEX idx_messages_external
ON messages(channel, external_id)
WHERE external_id IS NOT NULL;

CREATE INDEX idx_messages_turn
ON messages(turn_id)
WHERE turn_id IS NOT NULL;

CREATE TABLE memory_cards (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL REFERENCES scopes(id),
  legacy_id TEXT,

  kind TEXT NOT NULL CHECK (
    kind IN (
      'fact','event','preference','commitment',
      'feeling','persona','other'
    )
  ),

  topic TEXT NOT NULL DEFAULT '',
  subject_key TEXT,
  predicate_key TEXT,

  body TEXT NOT NULL,
  summary TEXT,

  state TEXT NOT NULL DEFAULT 'active' CHECK (
    state IN (
      'active','superseded','retired',
      'disputed','pending'
    )
  ),

  legacy_stage TEXT,
  legacy_heat REAL,

  pinned INTEGER NOT NULL DEFAULT 0
    CHECK(pinned IN (0,1)),

  importance REAL NOT NULL DEFAULT 0.5
    CHECK(importance BETWEEN 0 AND 1),

  confidence REAL NOT NULL DEFAULT 0.5
    CHECK(confidence BETWEEN 0 AND 1),

  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_mention_at INTEGER,

  mention_count INTEGER NOT NULL DEFAULT 0
    CHECK(mention_count >= 0),

  valid_from INTEGER,
  valid_to INTEGER,
  superseded_by TEXT,
  supersession_raw TEXT,
  supersession_reason TEXT,

  source_digest TEXT NOT NULL,

  UNIQUE(id, scope),
  UNIQUE(scope, legacy_id),

  FOREIGN KEY(superseded_by, scope)
    REFERENCES memory_cards(id, scope)
    DEFERRABLE INITIALLY DEFERRED,

  CHECK(valid_to IS NULL OR valid_from IS NULL
    OR valid_to > valid_from),

  CHECK(superseded_by IS NULL OR superseded_by <> id),

  CHECK(superseded_by IS NULL OR state = 'superseded')
) STRICT;

CREATE INDEX idx_cards_active
ON memory_cards(scope, state, pinned, importance);

CREATE INDEX idx_cards_time
ON memory_cards(scope, valid_from, valid_to);

CREATE INDEX idx_cards_semantic
ON memory_cards(scope, subject_key, predicate_key);

CREATE INDEX idx_cards_topic
ON memory_cards(scope, topic, kind);

CREATE TABLE card_mentions (
  card_id TEXT NOT NULL REFERENCES memory_cards(id),
  ordinal INTEGER NOT NULL,
  mentioned_at INTEGER NOT NULL,
  PRIMARY KEY(card_id, ordinal)
) STRICT;

CREATE TABLE card_evidence (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES memory_cards(id),
  message_id TEXT REFERENCES messages(id),
  record_id TEXT REFERENCES source_records(id),
  evidence_kind TEXT NOT NULL,
  legacy_ref TEXT,
  start_offset INTEGER,
  end_offset INTEGER,
  CHECK(
    message_id IS NOT NULL OR
    record_id IS NOT NULL OR
    legacy_ref IS NOT NULL
  ),
  CHECK(
    end_offset IS NULL OR start_offset IS NULL
    OR end_offset >= start_offset
  )
) STRICT;

CREATE INDEX idx_evidence_card
ON card_evidence(card_id);

CREATE TABLE candidates (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL REFERENCES scopes(id),
  record_id TEXT NOT NULL REFERENCES source_records(id),
  conversation_key TEXT,
  sender_raw TEXT,
  body TEXT NOT NULL,
  reason TEXT,
  kind TEXT,
  occurred_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','promoted','rejected','expired')),
  promoted_card_id TEXT REFERENCES memory_cards(id)
) STRICT;

CREATE INDEX idx_candidates_time
ON candidates(scope, status, occurred_at);

CREATE TABLE episodes (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL REFERENCES scopes(id),
  thread_id TEXT,
  kind TEXT NOT NULL CHECK (
    kind IN (
      'diary','private_diary','legacy_memory',
      'conversation','reflection','handoff'
    )
  ),
  title TEXT,
  body TEXT NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  source_record_id TEXT REFERENCES source_records(id),
  content_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,

  FOREIGN KEY(thread_id, scope)
    REFERENCES threads(id, scope),

  UNIQUE(id, scope),

  CHECK(ended_at IS NULL OR started_at IS NULL
    OR ended_at >= started_at)
) STRICT;

CREATE INDEX idx_episodes_time
ON episodes(scope, kind, started_at);

CREATE TABLE segments (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL REFERENCES scopes(id),
  thread_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (
    kind IN ('persona','rules','episode','snapshot','handoff')
  ),
  body TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  compiler_version TEXT NOT NULL,
  token_estimate INTEGER NOT NULL CHECK(token_estimate >= 0),
  from_seq INTEGER,
  through_seq INTEGER,
  created_at INTEGER NOT NULL,

  FOREIGN KEY(thread_id, scope)
    REFERENCES threads(id, scope),

  UNIQUE(id, scope),

  CHECK(through_seq IS NULL OR from_seq IS NULL
    OR through_seq >= from_seq)
) STRICT;

CREATE INDEX idx_segments_lookup
ON segments(scope, thread_id, content_hash);

CREATE TABLE context_revisions (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL REFERENCES scopes(id),
  thread_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision >= 0),
  through_seq INTEGER NOT NULL DEFAULT 0,
  handoff_json TEXT NOT NULL DEFAULT '{}'
    CHECK(json_valid(handoff_json)),
  created_at INTEGER NOT NULL,

  FOREIGN KEY(thread_id, scope)
    REFERENCES threads(id, scope),

  UNIQUE(thread_id, revision),
  UNIQUE(id, scope)
) STRICT;

CREATE TABLE revision_segments (
  revision_id TEXT NOT NULL,
  scope TEXT NOT NULL REFERENCES scopes(id),
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  segment_id TEXT NOT NULL,

  PRIMARY KEY(revision_id, ordinal),

  FOREIGN KEY(revision_id, scope)
    REFERENCES context_revisions(id, scope),

  FOREIGN KEY(segment_id, scope)
    REFERENCES segments(id, scope)
) STRICT;

CREATE TABLE compression_jobs (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  base_revision INTEGER NOT NULL,
  through_seq INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (
    state IN (
      'prepared','extracting','validating',
      'committed','aborted'
    )
  ),
  backup_ref TEXT,
  result_revision INTEGER,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
) STRICT;

CREATE UNIQUE INDEX idx_compression_running
ON compression_jobs(thread_id)
WHERE state IN ('prepared','extracting','validating');

CREATE UNIQUE INDEX idx_compression_committed
ON compression_jobs(thread_id, base_revision, through_seq)
WHERE state = 'committed';

CREATE TRIGGER episodes_immutable
BEFORE UPDATE ON episodes
BEGIN
  SELECT RAISE(ABORT, 'episodes are immutable');
END;

CREATE TRIGGER segments_immutable
BEFORE UPDATE ON segments
BEGIN
  SELECT RAISE(ABORT, 'segments are immutable');
END;

CREATE TABLE deliveries (
  delivery_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL REFERENCES scopes(id),
  thread_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('desktop','qq')),
  action TEXT NOT NULL CHECK (
    action IN ('message','sticker','poke')
  ),
  part_no INTEGER NOT NULL CHECK(part_no >= 0),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  payload_hash TEXT NOT NULL,

  state TEXT NOT NULL CHECK (
    state IN ('pending','sending','confirmed','failed','unknown')
  ),

  attempt_count INTEGER NOT NULL DEFAULT 0
    CHECK(attempt_count >= 0),

  external_receipt TEXT,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  confirmed_at INTEGER,

  FOREIGN KEY(thread_id, scope)
    REFERENCES threads(id, scope),

  UNIQUE(channel, thread_id, turn_id, part_no),

  CHECK(state <> 'confirmed' OR confirmed_at IS NOT NULL)
) STRICT;

CREATE INDEX idx_deliveries_pending
ON deliveries(channel, state, created_at);

CREATE TABLE usage_ledger (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL REFERENCES scopes(id),
  thread_id TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  request_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  step INTEGER NOT NULL DEFAULT 0 CHECK(step >= 0),
  attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt >= 0),

  purpose TEXT NOT NULL CHECK (
    purpose IN (
      'chat','compression','reflection',
      'verification','other'
    )
  ),

  input_tokens INTEGER CHECK(input_tokens >= 0),
  output_tokens INTEGER CHECK(output_tokens >= 0),
  cached_input_tokens INTEGER CHECK(cached_input_tokens >= 0),
  cache_write_tokens INTEGER CHECK(cache_write_tokens >= 0),
  reasoning_tokens INTEGER CHECK(reasoning_tokens >= 0),

  cost_micros INTEGER CHECK(cost_micros >= 0),
  currency TEXT,
  price_version TEXT,

  raw_usage_json TEXT CHECK (
    raw_usage_json IS NULL OR json_valid(raw_usage_json)
  ),

  occurred_at INTEGER NOT NULL,

  FOREIGN KEY(thread_id, scope)
    REFERENCES threads(id, scope),

  UNIQUE(provider, request_id),
  UNIQUE(scope, turn_id, step, attempt)
) STRICT;

CREATE INDEX idx_usage_time
ON usage_ledger(scope, occurred_at);

CREATE INDEX idx_usage_provider
ON usage_ledger(provider, model, occurred_at);

CREATE TABLE persona_assets (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL REFERENCES scopes(id),
  kind TEXT NOT NULL CHECK (
    kind IN ('canon','role','role_section')
  ),
  mode TEXT CHECK (
    mode IS NULL OR mode IN ('all','v1','v2')
  ),
  ordinal INTEGER,
  body TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source_record_id TEXT NOT NULL REFERENCES source_records(id)
) STRICT;

CREATE TABLE stickers (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL REFERENCES scopes(id),
  source TEXT NOT NULL,
  resource_id TEXT,
  remote_url TEXT,
  md5 TEXT,
  description TEXT,
  root_key TEXT,
  relative_path TEXT,
  animated INTEGER CHECK(animated IN (0,1)),
  byte_size INTEGER CHECK(byte_size >= 0),
  file_hash TEXT,
  availability TEXT NOT NULL CHECK (
    availability IN ('unverified','available','missing','blocked')
  ),
  created_at INTEGER,
  updated_at INTEGER,
  UNIQUE(scope, id)
) STRICT;

CREATE TABLE sticker_notes (
  sticker_id TEXT PRIMARY KEY REFERENCES stickers(id),
  local_note TEXT NOT NULL DEFAULT '',
  usage_hint TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]'
    CHECK(json_valid(tags_json)
      AND json_type(tags_json) = 'array'),
  use_count INTEGER NOT NULL DEFAULT 0
    CHECK(use_count >= 0),
  last_used_at INTEGER,
  last_context TEXT,
  source_record_id TEXT REFERENCES source_records(id)
) STRICT;

CREATE INDEX idx_sticker_availability
ON stickers(scope, availability, source);

CREATE TABLE search_docs (
  rowid INTEGER PRIMARY KEY,
  scope TEXT NOT NULL REFERENCES scopes(id),
  kind TEXT NOT NULL CHECK (
    kind IN ('card','message','episode')
  ),
  target_id TEXT NOT NULL,
  normalized TEXT NOT NULL,
  words TEXT NOT NULL,
  bigrams TEXT NOT NULL,
  unigrams TEXT NOT NULL,
  topic_terms TEXT NOT NULL,
  tokenizer_version INTEGER NOT NULL,
  UNIQUE(scope, kind, target_id)
) STRICT;

CREATE INDEX idx_search_scope
ON search_docs(scope, kind);

CREATE TABLE fallback_terms (
  term TEXT NOT NULL,
  doc_id INTEGER NOT NULL REFERENCES search_docs(rowid)
    ON DELETE CASCADE,
  weight REAL NOT NULL,
  PRIMARY KEY(term, doc_id)
) STRICT;

CREATE INDEX idx_fallback_doc
ON fallback_terms(doc_id);
