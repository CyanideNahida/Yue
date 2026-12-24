import { test } from 'node:test';
import assert from 'node:assert/strict';
import { opts, temp } from './helpers.js';
import { importLegacy } from '../src/import/run.js';
import { openDatabase } from '../src/db/open.js';
import { one } from '../src/domain/types.js';

test('import-cards', async (t) => {
    const options = opts(temp(t));
    const report = await importLegacy(options);
    assert.ok(report.semantic_pass && report.published);
    const db = openDatabase(options.databasePath, { readonly: true });
    try {
        assert.deepEqual({ ...report.cards }, { total: 250, active: 205, activeCold: 188, superseded: 7, retired: 38 });
        assert.equal(report.revived, 0);
        assert.equal(report.unresolvedReferences, 0);
        for (const [marker, expected] of [['refine:pruned', 33], ['promote:junk', 5]] as const) {
            assert.equal(one(db, "select count(*) n from memory_cards where supersession_raw=? and state='retired' and superseded_by is null", marker).n, expected);
        }
        assert.equal(one(db, "select count(*) n from card_mentions").n, 472);
        assert.equal(one(db, "select count(*) n from card_evidence where legacy_ref='历史'").n, 14);
        assert.equal(one(db, "select count(*) n from episodes where title='legacy_unverified'").n, 2);
        assert.equal(one(db, "select count(*) n from memory_cards where state='superseded' and valid_to is not null").n, 0);
    }
    finally {
        db.close();
    }
});
