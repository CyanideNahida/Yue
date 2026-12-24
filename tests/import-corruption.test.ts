import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, cpSync, appendFileSync } from 'node:fs';
import { opts, temp } from './helpers.js';
import { importLegacy } from '../src/import/run.js';

test('bad bytes, truncated and conflicting rows remain isolated', async (t) => {
    const dir = temp(t), options = opts(dir);
    const first = await importLegacy(options);
    const sourceRoot = join(dir, '异常');
    cpSync(options.sourceRoot, sourceRoot, { recursive: true });
    const path = join(sourceRoot, 'state/memory/archive/2026-08.jsonl');
    const line = readFileSync(path, 'utf8').slice(1).split('\r')[0]!;
    appendFileSync(path, line + '\n' + line.replace('样本', '冲突') + '\n');
    appendFileSync(path, Buffer.from([255, 10, 123]));
    const bad = await importLegacy({ ...options, sourceRoot });
    assert.equal(bad.duplicateRecords, 1);
    assert.equal(bad.quarantinedRecords, 3);
    assert.ok(bad.preservation_pass && !bad.semantic_pass && !bad.published);
    assert.equal((await importLegacy(options)).logicalHash, first.logicalHash);
});
