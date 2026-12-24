ALTER TABLE memory_cards ADD COLUMN event_at INTEGER;
CREATE INDEX card_event_time ON memory_cards(scope,event_at);
CREATE TABLE recall_traces(
 id INTEGER PRIMARY KEY, scope TEXT NOT NULL CHECK(scope!='private_diary'),
 thread_id TEXT NOT NULL, at INTEGER NOT NULL, query_digest TEXT NOT NULL,
 gate TEXT NOT NULL, selected_json TEXT NOT NULL, omitted_json TEXT NOT NULL,
 estimated_tokens INTEGER NOT NULL, invalidated INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX trace_scope ON recall_traces(scope,id DESC);
CREATE INDEX trace_thread ON recall_traces(scope,thread_id,id DESC);

CREATE TRIGGER trace_delete AFTER DELETE ON memory_cards BEGIN
 UPDATE recall_traces SET invalidated=1 WHERE scope=old.scope AND invalidated=0 AND
 (EXISTS(SELECT 1 FROM json_each(selected_json) WHERE json_extract(value,'$.id')=old.id)
 OR EXISTS(SELECT 1 FROM json_each(omitted_json) WHERE json_extract(value,'$.id')=old.id));
END;

CREATE TRIGGER trace_change AFTER UPDATE OF state,body,topic,event_at,superseded_by ON memory_cards BEGIN
 UPDATE recall_traces SET invalidated=1 WHERE scope=old.scope AND invalidated=0 AND
 (EXISTS(SELECT 1 FROM json_each(selected_json) WHERE json_extract(value,'$.id')=old.id)
 OR EXISTS(SELECT 1 FROM json_each(omitted_json) WHERE json_extract(value,'$.id')=old.id));
END;
