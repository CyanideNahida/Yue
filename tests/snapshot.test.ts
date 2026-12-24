import { test } from 'node:test';
import assert from 'node:assert/strict';
import { q, memory } from './helpers.js';
import { buildSnapshot } from '../src/memory/snapshot.js';

test('snapshot includes event and respects pinned budget', t => {
    const db = memory(t);
    assert.equal(buildSnapshot(db, q('')).items[0]?.id, 'a');
    assert.equal(buildSnapshot(db, { ...q(''), tokenBudget: 1 }).items.length, 0);
    db.exec("update memory_cards set valid_to=10,pinned=1");
    assert.deepEqual(buildSnapshot(db, q('')).items, []);
});
