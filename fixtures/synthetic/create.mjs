import { writeFileSync, mkdirSync } from 'node:fs';
const dir = new URL('./旧 桥/', import.meta.url);
function save(path, value) {
    const url = new URL(path, dir);
    mkdirSync(new URL('.', url), { recursive: true });
    const raw = typeof value === 'string' ? value : JSON.stringify(value);
    writeFileSync(url, '\uFEFF' + raw.replaceAll('\n', '\r\n'));
}
const ts = 1788000000000;
const cards = Array.from({ length: 250 }, (_, i) => ({
    id: 'c' + i,
    text: '合成记忆' + i,
    type: i < 100 ? 'event' : i < 186 ? 'fact' : i < 210 ? 'preference' : i < 230 ? 'commitment' : 'feeling',
    topic: '合成',
    stage: i < 188 || i >= 247 ? 'cold' : i < 243 ? 'detail' : 'summary',
    pinned: false,
    createdAt: ts,
    updatedAt: ts,
    ...(i === 0 ? {} : { heat: 1 }),
    ...(i < 236 ? { mentionTimes: [ts, ts + 1], lastMentionAt: ts, sourceRefs: ['旧证据'] } : { source: '历史', used: 2, usedByDay: { a: 1 }, topicRaw: ['瓷瓶'] }),
    ...(i < 13 ? {} : { supersededBy: i < 205 ? null : i < 212 ? 'c' + (i - 205) : i < 245 ? 'refine:pruned' : 'promote:junk' })
}));
save('state/memory/cards.json', { version: 1, cards });
save('state/memory/continuity.json', { basePersona: '测试', mood: ['晴'], ongoing: [{ cardId: 'c1', done: false }, { cardId: 'c2', done: true }], updatedAt: ts, handoff: '待核实', handoffAt: ts - 1, autoCardTimes: [ts], handoffShort: '短交接', moodAt: ts - 2, lastMaintenanceDay: '2026-01-01' });
save('state/memory/archive/2026-08.jsonl', Array.from({ length: 400 }, (_, i) => {
    const from = ['me', 'user', 'owner', 'self'][i % 4], msgId = i < 300 ? '' : 'repeat';
    return JSON.stringify({ key: ['dm', msgId, from, ts + i].join('|'), conv: 'dm', from, msgId, ts: ts + i, text: ' 对话样本 ' + i + ' ', media: [] });
}).join('\n\n') + '\n');
const candidate = JSON.stringify({ conv: 'dm', from: 'user', text: '候选', reason: '测试', type: '', ts });
save('state/memory/candidates.jsonl', candidate + '\n' + candidate);
for (const file of ['Yue-diary.md', 'Yue-diary-private.md', 'memory.md']) {
    save('diary/' + file, '前言 e\u0301\n### 2026-10-10\n整天\n### 2026-10-11\n#### 10:30\n' + (file.includes('private') ? '隐秘宝石' : '普通日常') + '\n#### 10:30\n再次记录\n');
}
save('roles/玥.md', '开头\n# 【一代】旧\n隐藏内容\n## 公用\n语气\n# (reserved2)\n现代\n空格分条\n## 回复示例（空格分条）\n你好 再见');
save('persona/canon.json', { _comment: '忽略', name: '合成', shortName: '合', aliases: ['例'], owner: { name: '测试', callAs: ['甲'], selfCall: ['我'] }, identityLines: ['合成身份'], boundaries: ['边界'], forbiddenPhrases: ['禁用'], diary: { dir: 'diary', ownerFile: 'Yue-diary.md', selfFile: 'Yue-diary-private.md' } });
save('state/stickers.json', [{ id: 'one', desc: '描述', localNote: '备注', usage: '用途', tags: ['测试'], localPath: '图 库/图.png', url: 'https://example.invalid/a?secret=test', createdAt: '2026-01-01T00:00:00Z' }, { id: 'bad', localPath: '../out.png' }, { id: 'missing', localPath: '图 库/不存在.gif' }]);
save('state/sticker-local-notes.json', { '甲/乙': { localNote: '单独备注', usage: '', tags: ['笑'], useCount: 0, lastUsedAt: 0 } });
mkdirSync(new URL('图 库/', dir), { recursive: true });
writeFileSync(new URL('图 库/图.png', dir), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
