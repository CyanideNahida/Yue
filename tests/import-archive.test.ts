import { test } from 'node:test';
import assert from 'node:assert/strict';
import { opts, temp } from './helpers.js';
import { importLegacy } from '../src/import/run.js';
import { openDatabase } from '../src/db/open.js';
import { one } from '../src/domain/types.js';

test('import-archive', async (t) => {
    const options = opts(temp(t));
    const report = await importLegacy(options);
    assert.ok(report.semantic_pass && report.published);
    const db = openDatabase(options.databasePath, { readonly: true });
    try {
        assert.equal(one(db, "select count(*) n from messages where external_id is null").n, 300);
        assert.equal(one(db, "select count(*) n from messages where external_id='repeat'").n, 100);
        assert.equal(report.unknownSenderRoles, 200);
        assert.equal(one(db, "select body from messages order by seq").body, ' 对话样本 0 ');
        assert.equal(one(db, "select count(*) n from candidates where kind is null and status='pending'").n, 2);
    }
    finally {
        db.close();
    }
});
