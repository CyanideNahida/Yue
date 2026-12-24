import { createHash } from 'node:crypto';
import { openDatabase, type YueDatabase } from './open.js';
import { verifyDatabase } from './migrate.js';
import { rows } from '../domain/types.js';

export function logicalDigest(db: YueDatabase, importOnly = false) {
    const h = createHash('sha256');
    for (const { name } of rows(db, "select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not like 'memory_fts%' order by name")) {
        if (!/^\w+$/.test(name))
            throw Error('INVALID_TABLE');
        if (importOnly && ['import_runs','sticker_media'].includes(name)) continue;
        h.update(name);
        // Private entries already carry a content hash. Keep their bodies inside SQLite.
        const fields = name === 'episodes' ? rows(db, "pragma table_info(episodes)").map(c =>
            c.name === 'body' ? "case when kind!='private_diary' then body end as body" : '"' + c.name.replaceAll('"','""') + '"'
        ).join(',') : '*';
        for (const r of db.prepare('select ' + fields + ' from "' + name + '" order by rowid').iterate()) {
            for (const [k, v] of Object.entries(r))
                if (v instanceof Uint8Array) {
                    h.update(v);
                    delete r[k];
                }
            // Operational asset checks do not modify the source snapshot.
            if (importOnly && name === 'stickers') {
                delete r.availability;
                delete r.file_hash;
            }
            h.update(JSON.stringify(r));
        }
    }
    return h.digest('hex');
}

export async function backupDatabase(db: YueDatabase, destination: string) {
    const digest = logicalDigest(db);
    db.prepare('VACUUM INTO ?').run(destination);
    const copy = openDatabase(destination, { readonly: true });
    try {
        const report = verifyDatabase(copy);
        if (!report.integrityCheck || report.foreignKeyViolations || logicalDigest(copy) !== digest)
            throw Error('BACKUP_MISMATCH');
        return { ...report, digest };
    }
    finally {
        copy.close();
    }
}

export type BackupReport = Awaited<ReturnType<typeof backupDatabase>>;
