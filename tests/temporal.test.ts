import { test } from 'node:test';
import assert from 'node:assert/strict';
import { q, memory } from './helpers.js';
import { one } from '../src/domain/types.js';
import { recall } from '../src/memory/recall.js';
import { supersedeCard, checkCycles } from '../src/memory/temporal.js';

test('supersession interval, evidence rollback and cycles', t => {
    const db = memory(t);
    const input = { oldId: 'a', newCard: { id: 'b', scope: 's', body: '山顶', kind: 'fact', createdAt: 10 }, at: 10, messageIds: ['missing'] };
    assert.throws(() => supersedeCard(db, input));
    assert.equal(one(db, 'select count(*) n from memory_cards').n, 1);
    db.exec(`insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at)
 values('proof','s','t','desktop','user','k','证据',10,10)`);
    supersedeCard(db, { ...input, messageIds: ['proof'] });
    assert.equal(recall(db, { ...q('海边'), asOf: 9, mode: 'historical' })[0]?.historical, true);
    assert.deepEqual(recall(db, { ...q('海边'), mode: 'historical' }), []);
    assert.equal(recall(db, q('山顶'))[0]?.id, 'b');
    db.exec("update memory_cards set state='superseded',superseded_by='a' where id='b'");
    assert.throws(() => checkCycles(db), /CYCLE/);
});
