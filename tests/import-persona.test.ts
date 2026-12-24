import { test } from 'node:test';
import assert from 'node:assert/strict';
import { opts, temp } from './helpers.js';
import { importLegacy } from '../src/import/run.js';
import { openDatabase } from '../src/db/open.js';
import { one } from '../src/domain/types.js';

test('import-persona', async (t) => {
    const options = opts(temp(t));
    const report = await importLegacy(options);
    assert.ok(report.semantic_pass && report.published);
    const db = openDatabase(options.databasePath, { readonly: true });
    try {
        assert.equal(one(db, "select count(*) n from persona_assets where kind='role_section'").n, 5);
        assert.equal(one(db, "select count(*) n from persona_assets where kind='canon'").n, 1);
        assert.ok(one(db, "select value_json from kv where key='legacy.roleV2'").value_json);
    }
    finally {
        db.close();
    }
});
