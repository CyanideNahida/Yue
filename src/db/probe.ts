import { DatabaseSync } from 'node:sqlite';

export interface DatabaseCapabilities {
    node: string;
    electron: string | null;
    sqlite: string;
    fts5: boolean;
    journalMode: string;
}

export function probeSqlite(): DatabaseCapabilities {
    const db = new DatabaseSync(':memory:');
    try {
        let fts5 = true;
        try {
            db.exec('CREATE VIRTUAL TABLE probe USING fts5(body)');
        }
        catch {
            fts5 = false;
        }
        return { node: process.version, electron: process.versions.electron ?? null, sqlite: String(db.prepare('select sqlite_version() v').get()?.v), fts5, journalMode: String(db.prepare('pragma journal_mode').get()?.journal_mode) };
    }
    finally {
        db.close();
    }
}
