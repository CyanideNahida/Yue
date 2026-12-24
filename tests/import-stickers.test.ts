import { test } from 'node:test';
import assert from 'node:assert/strict';
import { opts, temp } from './helpers.js';
import { importLegacy } from '../src/import/run.js';
import { openDatabase } from '../src/db/open.js';
import { one } from '../src/domain/types.js';

test('import-stickers', async (t) => {
    const options = opts(temp(t));
    const report = await importLegacy(options);
    assert.ok(report.semantic_pass && report.published);
    const db = openDatabase(options.databasePath, { readonly: true });
    try {
        assert.equal(one(db, "select remote_url from stickers where id='one'").remote_url, 'https://example.invalid/a');
        assert.equal(one(db, "select local_note from sticker_notes where sticker_id='甲/乙'").local_note, '单独备注');
        for (const state of ['available', 'missing', 'blocked', 'unverified'])
            assert.equal(one(db, 'select count(*) n from stickers where availability=?', state).n, 1);
    }
    finally {
        db.close();
    }
});
