import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { synthetic, fixture } from '../src/eval/runner.js';
import { generate } from '../src/eval/generate.js';

test('seed and offline gates', () => {
    assert.deepEqual(JSON.parse(readFileSync(fixture, 'utf8')), generate());
    for (const mode of [true, false]) {
        const r = synthetic(mode);
        assert.ok(r.pass);
        assert.equal(r.drift, 0);
    }
});
