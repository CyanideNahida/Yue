import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/open.js';
import { migrate } from '../src/db/migrate.js';
import { one } from '../src/domain/types.js';

test('migration rollback, restart, FK and immutable tables', () => {
    const db = openDatabase(':memory:');
    db.exec('create table threads(x)');
    assert.throws(() => migrate(db));
    assert.equal(one(db, "select count(*) n from sqlite_master where name='scopes'").n, 0);
    db.exec('drop table threads');
    migrate(db);
    migrate(db);
    assert.equal(one(db, 'pragma user_version').user_version, 1);
    assert.throws(() => db.exec("insert into threads values('x','bad','qq',null,0)"));
    db.exec(`insert into scopes values('s','yue','owner','p',0);
 insert into threads values('t','s','desktop',null,0);
 insert into episodes(id,scope,kind,body,content_hash,created_at) values('a','s','diary','test','h',0);
 insert into segments(id,scope,thread_id,kind,body,content_hash,created_at,token_estimate,compiler_version) values('b','s','t','episode','test','h',0,1,'1')`);
    for (const table of ['episodes', 'segments'])
        assert.throws(() => db.exec("update " + table + " set body='edit'"), /immutable/);
    db.close();
});
