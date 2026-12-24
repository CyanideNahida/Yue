import { test } from 'node:test';
import assert from 'node:assert/strict';
import { opts, temp } from './helpers.js';
import { importLegacy } from '../src/import/run.js';
import { openDatabase } from '../src/db/open.js';
import { one } from '../src/domain/types.js';

test('import-diary', async (t) => {
    const options = opts(temp(t));
    const report = await importLegacy(options);
    assert.ok(report.semantic_pass && report.published);
    const db = openDatabase(options.databasePath, { readonly: true });
    try {
        assert.equal(report.uncoveredBytes, 0);
        assert.equal(report.privateIndexLeaks, 0);
        assert.deepEqual(report.headings.private_diary, { dates: 2, times: 2 });
        assert.equal(one(db, "select count(*) n from episodes where kind='private_diary'").n, 5);
        assert.equal(one(db, "select count(*) n from search_docs where normalized like '%隐秘宝石%'").n, 0);
        assert.equal(one(db, "select count(*) n from memory_fts where memory_fts match '宝石'").n, 0);
    }
    finally {
        db.close();
    }
});
