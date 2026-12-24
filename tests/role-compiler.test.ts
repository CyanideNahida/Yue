import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileRole, validateCanon } from '../src/persona/role-compiler.js';

test('channel trimming and generation conversion', () => {
    const raw = '# [v1]\n旧版\n# [v2]\n温和\n空格分条\n# 回复示例（空格分条）\n你好 朋友\n# QQ工具\nsend_message\n# 私聊\n私人称呼';
    for (const target of ['desktop', 'qq-reserved2', 'qq-group'] as const) {
        const { text } = compileRole(raw, target);
        if (target === 'qq-reserved2') {
            assert.equal(text, raw);
            continue;
        }
        assert.doesNotMatch(text, /旧版|空格分条/);
        assert.match(text, /你好\n朋友/);
        if (target === 'desktop')
            assert.doesNotMatch(text, /send_message/);
        if (target === 'qq-group')
            assert.doesNotMatch(text, /私人称呼/);
    }
    assert.equal(validateCanon({}).valid, false);
});
