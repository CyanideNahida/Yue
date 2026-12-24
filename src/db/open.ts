import { normalizedBody } from '../memory/tokenize.js';
import { DatabaseSync } from 'node:sqlite';
import { probeSqlite } from './probe.js';
import type { YueDatabase } from '../domain/types.js';

export type { YueDatabase };

export function openDatabase(path: string, options: {
    readonly?: boolean;
    searchMode?: 'auto' | 'fts5' | 'fallback';
} = {}): YueDatabase {
    const fts = probeSqlite().fts5;
    if (!fts && options.searchMode === 'fts5')
        throw Error('NO_FTS');
    const db = new DatabaseSync(path, { readOnly: !!options.readonly }) as YueDatabase;
    try {
        db.function('normalized_body',{deterministic:true},value=>normalizedBody(String(value)));
        db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA temp_store=MEMORY; PRAGMA recursive_triggers=ON;');
        if (!options.readonly)
            db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
        db.searchMode = fts && options.searchMode !== 'fallback' ? 'fts5' : 'fallback';
        if (options.readonly && !db.prepare("select 1 from sqlite_master where name='memory_fts'").get())
            db.searchMode = 'fallback';
        return db;
    }
    catch (e) {
        db.close();
        throw e;
    }
}
