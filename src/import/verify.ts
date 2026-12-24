import { verifyDatabase } from '../db/migrate.js';
import { logicalDigest } from '../db/backup.js';
import { one, rows, type YueDatabase } from '../domain/types.js';
import { hash } from '../domain/identity.js';
import type { SourceManifest } from './manifest.js';

export async function verifyImport(db: YueDatabase, m: SourceManifest) {
    const count = (sql: string) => Number(one(db, 'select count(*) n from ' + sql).n);
    const checks = verifyDatabase(db);
    let preservedBytes = 0, invalidFiles = 0, uncoveredBytes = 0;
    const headings: Record<string, {
        dates: number;
        times: number;
    }> = {};
    for (const f of m.files) {
        const item = one(db, 'select * from source_files where relative_path=? and sha256=?', f.path, f.sha256);
        if (!item.id || hash(item.raw_bytes) !== f.sha256 || item.byte_length !== f.size) {
            invalidFiles++;
            continue;
        }
        preservedBytes += item.byte_length;
        if (['diary', 'private_diary', 'legacy_memory'].includes(f.kind)) {
            let cursor = 0;
            const stats = headings[f.kind] ??= { dates: 0, times: 0 };
            for (const r of rows(db, "select locator,raw_json from source_records where file_id=? order by rowid", item.id)) {
                const [, a, b] = r.locator.split(':');
                if (+a !== cursor)
                    uncoveredBytes += Math.abs(+a - cursor) || f.size;
                cursor = +b || 0;
                const meta = JSON.parse(r.raw_json ?? '{}');
                if (meta.time)
                    stats.times++;
                else if (meta.date)
                    stats.dates++;
            }
            uncoveredBytes += Math.abs(f.size - cursor);
        }
    }
    const sourceRecords = count('source_records'), mappedRecords = count("source_records where status='mapped'"), duplicateRecords = count("source_records where status='duplicate'"), preservedRecords = count("source_records where status='preserved'"), quarantinedRecords = count("source_records where status='quarantined'");
    const privateIndexLeaks = count(`search_docs d join scopes s on s.id=d.scope where s.kind in ('private_diary','quarantine') or (d.kind='episode' and exists(select 1 from episodes e where e.id=d.target_id and e.kind='private_diary'))`);
    const revived = count("memory_cards where supersession_raw!='' and state='active'");
    let unlinked = count("source_records r where status='mapped' and not exists(select 1 from source_links where record_id=r.id)");
    for (const table of ['memory_cards', 'messages', 'episodes', 'candidates', 'stickers', 'sticker_notes', 'persona_assets', 'kv']) {
        const col = table === 'sticker_notes' ? 'sticker_id' : table === 'kv' ? 'key' : 'id';
        unlinked += count(`${table} t where ${table==='kv'?"t.key!='assets.current' and t.key not glob 'legacy.social.*' and ":''}not exists(select 1 from source_links l where l.target_kind='${table}' and l.target_id=t.${col})`);
    }
    const expectedKinds = ['cards','continuity','archive','candidates','diary','private_diary','legacy_memory','canon','role','stickers','notes'];
    const missingKinds = expectedKinds.filter(kind => !m.files.some(f => f.kind === kind));
    const sourceBytes = m.files.reduce((a, f) => a + f.size, 0);
    const preservation_pass = !!m.files.length && !invalidFiles && count('source_files') === m.files.length && sourceBytes === preservedBytes && sourceRecords === mappedRecords + duplicateRecords + preservedRecords + quarantinedRecords && checks.integrityCheck && !checks.foreignKeyViolations;
    const semantic_pass = preservation_pass && !!sourceRecords && !quarantinedRecords && !privateIndexLeaks && !unlinked && !revived && !uncoveredBytes;
    const logicalHash = logicalDigest(db, true);
    const previous = one(db, 'select manifest_hash,report_json from import_runs limit 1');
    const sourceChangedDuringImport = previous.manifest_hash !== m.digest;
    const idempotent = !previous.report_json || JSON.parse(previous.report_json).logicalHash === logicalHash;
    return { ...checks, missingKinds,
        sourceFiles: m.files.length, sourceBytes, preservedBytes, invalidFiles, sourceRecords, mappedRecords, duplicateRecords, preservedRecords, quarantinedRecords, 
        unresolvedReferences: count("source_records where issue_code like 'UNRESOLVED_%'"), unknownSenderRoles: count("messages where role='unknown'"), 
        missingAssets: count("stickers where availability='missing'"), headings, uncoveredBytes, unlinked, privateIndexLeaks, revived, logicalHash, idempotent, sourceChangedDuringImport, preservation_pass, 
        semantic_pass: semantic_pass && !sourceChangedDuringImport && idempotent, 
        assets: rows(db, 'select kind,count(*) n from source_records group by kind'), 
        issues: rows(db, 'select kind,issue_code,count(*) n from source_records where issue_code is not null group by kind,issue_code'), 
        cards: one(db, `select count(*) total,count(*) filter(where state='active') active,count(*) filter(where state='active' and legacy_stage='cold') activeCold,count(*) filter(where state='superseded') superseded,count(*) filter(where state='retired') retired from memory_cards`), 
        limitations: ['LEGACY_MEDIA_MAY_BE_LOST', 'LEGACY_TEXT_MAY_BE_TRUNCATED'] };
}

export type VerificationReport = Awaited<ReturnType<typeof verifyImport>>;
