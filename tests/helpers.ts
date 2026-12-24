import { join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { TestContext } from 'node:test';
import { openDatabase } from '../src/db/open.js';
import { migrate } from '../src/db/migrate.js';
import { insertCard } from '../src/memory/repository.js';
import { rebuildSearchIndex } from '../src/memory/indexer.js';

export function temp(t: TestContext) {
    mkdirSync('var', { recursive: true });
    const dir = mkdtempSync('var/测试 玥 ');
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
    return dir;
}

export function opts(dir: string) {
    return { sourceRoot: 'fixtures/synthetic/旧 桥', databasePath: join(dir, '记忆 库.db'), strict: true, dryRun: false, timezone: 'Asia/Shanghai' as const, verifyAssets: true };
}

export function memory(t: TestContext, fallback = false) {
    const db = openDatabase(':memory:', { searchMode: fallback ? 'fallback' : 'auto' });
    t.after(() => db.close());
    migrate(db);
    db.exec("insert into scopes values('s','yue','owner','p',0);insert into threads values('t','s','desktop',null,0)");
    insertCard(db, { id: 'a', scope: 's', body: '海边漫步', createdAt: 1, kind: 'event', stage: 'cold' });
    rebuildSearchIndex(db);
    return db;
}
export const q = (text: string) => ({ principalId: 'p', threadId: 't', asOf: 10, limit: 3, text, mode: 'current' as const });
