import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoleSections } from '../src/persona/role-parser.js';

test('preamble, mixed brackets and reset lint', () => {
    const sections = parseRoleSections('前言\n# [v1]\n## 子标题\n# （reserved2）\n# 〔一代〕\n# 【二代】');
    assert.deepEqual(sections.map(s => s.mode), ['all', 'v1', 'all', 'v2', 'v1', 'v2']);
    assert.equal(sections[2]?.warning, 'MODE_RESET');
});
