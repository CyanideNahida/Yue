import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize } from '../src/memory/tokenize.js';

test('NFKC, astral bigrams and date boundaries', () => {
    const t = tokenize('ＡＢＣ123 2026-03-01 𠀀中。海\n边');
    assert.ok(t.words.includes('abc123'));
    assert.ok(t.bigrams.includes('𠀀中'));
    assert.deepEqual(t.dates, ['2026-03-01']);
    assert.ok(!t.bigrams.includes('海边') && !t.bigrams.includes('中海'));
});
