import { test } from 'node:test';
import assert from 'node:assert/strict';
import { q, memory } from './helpers.js';
import { one } from '../src/domain/types.js';
import { recall } from '../src/memory/recall.js';

test('cold event, MATCH operators and weak query', t => {
    const db = memory(t);
    assert.equal(recall(db, q('海边'))[0]?.id, 'a');
    assert.deepEqual(recall(db, q('海洋企鹅 OR " *')), []);
    assert.equal(one(db, "select mention_count n from memory_cards").n, 0);
});
