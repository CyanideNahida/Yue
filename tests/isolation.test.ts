import { test } from 'node:test';
import assert from 'node:assert/strict';
import { q, memory } from './helpers.js';
import { one } from '../src/domain/types.js';
import { recall } from '../src/memory/recall.js';
import { rebuildSearchIndex } from '../src/memory/indexer.js';

test('scope spoof, raw thread boundaries and private diary', t => {
    const db = memory(t);
    db.exec(`insert into scopes values('g','yue','group','p',0),('d','yue','private_diary','p',0);
 insert into threads values('qq','s','qq',null,0),('group','g','qq',null,0),('diary','d','desktop',null,0);
 insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values('m','s','qq','qq','user','k','跨端密信',1,1);
 insert into episodes(id,scope,kind,body,created_at,content_hash) values('ep','d','private_diary','机密资料',1,'h')`);
    rebuildSearchIndex(db);
    assert.throws(() => recall(db, { ...q('海边'), principalId: 'stranger' }));
    assert.throws(() => recall(db, { ...q('机密资料'), threadId: 'diary' }));
    const spoof = { ...q('海边'), scope: 's', threadId: 'group' };
    assert.deepEqual(recall(db, spoof), []);
    assert.deepEqual(recall(db, q('跨端密信')), []);
    assert.equal(recall(db, { ...q('跨端密信'), threadId: 'qq' })[0]?.id, 'm');
    assert.equal(one(db, "select count(*) n from search_docs where scope='d'").n, 0);
});
