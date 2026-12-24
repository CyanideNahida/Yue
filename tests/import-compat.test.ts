import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { opts, temp } from './helpers.js';
import { scanLegacySource } from '../src/import/manifest.js';
import { importLegacy } from '../src/import/run.js';
import { validateCanon } from '../src/persona/role-compiler.js';

const canon = JSON.parse(new TextDecoder().decode(readFileSync('fixtures/synthetic/旧 桥/persona/canon.json')));
const boundaries = [{ text: '保守秘密', keywords: ['隐私', '保密'] }];

test('canon accepts both boundary schemas and rejects invalid entries', () => {
    assert.ok(validateCanon(canon).valid);
    assert.ok(validateCanon({ ...canon, boundaries }).valid);
    for (const invalid of [[], [null], ['边界', ...boundaries], [{ text: ' ', keywords: ['词'] }],
        [{ text: '规则', keywords: [] }], [{ text: '规则', keywords: ['词', ' '] }]]) {
        assert.equal(validateCanon({ ...canon, boundaries: invalid }).valid, false);
    }
});

test('qq-diary fallback and BOM canon paths resolve only once', async t => {
    const root = temp(t);
    mkdirSync(join(root, 'qq-diary'));
    mkdirSync(join(root, 'persona'));
    for (const name of [canon.diary.ownerFile, canon.diary.selfFile])
        writeFileSync(join(root, 'qq-diary', name), '### 2026-12-19\n合成日记');
    const kinds = async () => (await scanLegacySource(root)).files.map(f => f.kind).sort();
    assert.deepEqual(await kinds(), ['diary', 'private_diary']);
    const diary = { ...canon.diary, dir: './qq-diary/' };
    writeFileSync(join(root, 'persona/canon.json'), '\uFEFF' + JSON.stringify({ ...canon, boundaries, diary }));
    assert.deepEqual(await kinds(), ['canon', 'diary', 'private_diary']);
    const report = await importLegacy({ ...opts(root), sourceRoot: root, dryRun: true });
    assert.ok(report.semantic_pass);
    assert.equal(report.privateIndexLeaks, 0);
});

test('custom diary names, private aliases and unsafe config', async t => {
    const root = temp(t);
    mkdirSync(join(root, 'persona'));
    mkdirSync(join(root, '日记 本'));
    for (const name of ['公开.md', '私密.md']) writeFileSync(join(root, '日记 本', name), '正文');
    async function scan(ownerFile: string, selfFile: string) {
        const diary = { dir: '日记 本', ownerFile, selfFile };
        writeFileSync(join(root, 'persona/canon.json'), JSON.stringify({ ...canon, diary }));
        return (await scanLegacySource(root)).files.filter(f => f.kind !== 'canon').map(f => f.kind).sort();
    }
    assert.deepEqual(await scan('公开.md', '私密.md'), ['diary', 'private_diary']);
    assert.deepEqual(await scan('私密.md', './私密.md'), ['private_diary']);
    assert.deepEqual(await scan('../公开.md', '私密.md'), []);
    assert.deepEqual(await scan('公开.md', 'config.json'), []);
});

test('unknown markers stay retired and are reported', async t => {
    const root = temp(t);
    const card = { id: 'unknown', type: 'fact', text: '合成', createdAt: 1, updatedAt: 1, supersededBy: 'unknown:marker' };
    writeFileSync(join(root, 'cards.json'), JSON.stringify({ cards: [card] }));
    const report = await importLegacy({ ...opts(root), sourceRoot: root, dryRun: true });
    assert.equal(report.cards.retired, 1);
    assert.equal(report.unresolvedReferences, 1);
    assert.equal(report.revived, 0);
});
