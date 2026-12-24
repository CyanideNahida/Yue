import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { temp, memory } from './helpers.js';
import { one } from '../src/domain/types.js';
import { openDatabase } from '../src/db/open.js';
import { migrate } from '../src/db/migrate.js';
import { transaction } from '../src/db/transaction.js';
import { bindEvidence } from '../src/memory/evidence.js';

test('WAL snapshots exclude uncommitted writes and serialize writers', t => {
    const path = join(temp(t), '并发.db');
    const a = openDatabase(path), b = openDatabase(path);
    try {
        migrate(a);
        b.exec('pragma busy_timeout=10');
        transaction(a, () => {
            a.exec("insert into scopes values('s','yue','owner','p',0)");
            assert.equal(one(b, 'select count(*) n from scopes').n, 0);
            assert.throws(() => transaction(b, () => { }), /locked/);
        });
        assert.equal(one(b, 'select count(*) n from scopes').n, 1);
        assert.throws(() => transaction(b, async () => { }), /ASYNC_TRANSACTION/);
    }
    finally {
        a.close();
        b.close();
    }
});

test('foreign evidence cannot be attached', t => {
    const db = memory(t);
    db.exec(`insert into scopes values('g','yue','group','p',0);
 insert into threads values('group','g','qq',null,0);
 insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values('m','g','group','qq','user','k','其他作用域',1,1)`);
    assert.throws(() => bindEvidence(db, 'a', 'm'), /INVALID_EVIDENCE/);
});
