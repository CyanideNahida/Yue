import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { cpSync, writeFileSync, existsSync } from 'node:fs';
import { opts, temp } from './helpers.js';
import { importLegacy } from '../src/import/run.js';

test('repeat, dry run, manifest changes and source guard', async (t) => {
    const dir = temp(t), options = opts(dir);
    const dry = await importLegacy({ ...options, dryRun: true });
    assert.ok(!existsSync(options.databasePath));
    const first = await importLegacy(options), second = await importLegacy(options);
    assert.equal(first.logicalHash, dry.logicalHash);
    assert.equal(second.logicalHash, first.logicalHash);
    assert.ok(second.published);
    await assert.rejects(importLegacy({ ...options, databasePath: join(options.sourceRoot, 'bad.db') }));
    const copy = join(dir, '合成');
    cpSync(options.sourceRoot, copy, { recursive: true });
    const pending = importLegacy({ ...options, sourceRoot: copy, dryRun: true });
    writeFileSync(join(copy, 'cards.json'), '{}');
    assert.equal((await pending).sourceChangedDuringImport, true);
});
