import { test } from 'node:test';
import assert from 'node:assert/strict';
import { q, memory } from './helpers.js';
import { migrate } from '../src/db/migrate.js';
import { one } from '../src/domain/types.js';
import { recall } from '../src/memory/recall.js';

test('fallback without virtual table then migration to FTS', t => {
    const db = memory(t, true);
    assert.equal(one(db, "select count(*) n from sqlite_master where name='memory_fts'").n, 0);
    assert.equal(recall(db, q('海边'))[0]?.id, 'a');
    db.searchMode = 'fts5';
    migrate(db);
    assert.equal(recall(db, q('海边'))[0]?.id, 'a');
});
