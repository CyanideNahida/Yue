import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { temp } from './helpers.js';
import { openDatabase } from '../src/db/open.js';
import { migrate } from '../src/db/migrate.js';
import { backupDatabase, logicalDigest } from '../src/db/backup.js';

test('WAL backup and reopen with spaces and Chinese paths', async (t) => {
    const dir = temp(t);
    const path = join(dir, '原件.db');
    const db = openDatabase(path);
    const copy = join(dir, "玥 ' 备份.db");
    let report;
    try {
        migrate(db);
        db.exec("insert into scopes values('s','yue','owner','p',0)");
        report = await backupDatabase(db, copy);
    } finally {
        db.close();
    }
    for (const file of [copy, path]) {
        const d = openDatabase(file);
        try {
            migrate(d);
            assert.equal(logicalDigest(d), report.digest);
        } finally {
            d.close();
        }
    }
});
