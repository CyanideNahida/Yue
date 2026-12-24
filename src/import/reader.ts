import { transaction } from '../db/transaction.js';
import type { Row, YueDatabase } from '../domain/types.js';
import { stableId, hash } from '../domain/identity.js';
import type { SourceFile } from './manifest.js';
export const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

export function required(x: unknown): string {
    if (typeof x !== 'string' || !x)
        throw Error('MISSING_FIELD');
    return x;
}

export function body(x: unknown): string {
    if (typeof x !== 'string')
        throw Error('INVALID_BODY');
    return x;
}

export class Reader {
    readonly fileId: string;
    readonly scope: string;
    constructor(readonly db: YueDatabase, readonly file: SourceFile, readonly raw: Buffer, readonly counts: Map<string, number>, readonly previous?:Set<string>) {
        this.fileId = stableId('file', file.path, file.sha256);
        this.scope = file.kind === 'private_diary' ? 'private_diary' : 'owner';
    }
    record(locator: string, value: unknown, map?: (id: string, link: (kind: string, target: string) => void) => string | void) {
        const id = stableId('record', this.fileId, locator);
        const json = JSON.stringify(value) ?? null;
        if (this.previous?.has(locator+':'+hash(json??locator))) return;
        this.db.prepare('INSERT INTO source_records VALUES(?,?,?,?,?,?,?,?,?)').run(id, this.fileId, this.scope, locator, this.file.kind, json, hash(json ?? locator), map ? 'mapped' : 'quarantined', map ? null : 'INVALID_INPUT');
        if (!map)
            return;
        try {
            transaction(this.db, () => {
                const issue = map(id, (kind, target) => { this.db.prepare('INSERT INTO source_links VALUES(?,?,?)').run(id, kind, target); });
                if (issue)
                    this.db.prepare('UPDATE source_records SET status=?,issue_code=? WHERE id=?').run(issue === 'DUPLICATE' ? 'duplicate' : issue === 'PRESERVED' ? 'preserved' : 'mapped', issue, id);
            });
        }
        catch (e) {
            const code = e instanceof Error && /^[A-Z_]+$/.test(e.message) ? e.message : 'MAPPING_ERROR';
            this.db.prepare("UPDATE source_records SET status='quarantined',issue_code=? WHERE id=?").run(code, id);
        }
    }
    lines(fn: (row: Row, id: string, link: (kind: string, target: string) => void) => string | void) {
        let start = 0, n = 0;
        while (start < this.raw.length) {
            const lf = this.raw.indexOf(10, start), end = lf < 0 ? this.raw.length : lf;
            const locator = 'line:' + (++n);
            try {
                const text = decode(this.raw.subarray(start, end));
                if (text.trim()) {
                    const value = JSON.parse(text);
                    this.record(locator, value, (id, link) => fn(value, id, link));
                }
            }
            catch {
                this.record(locator, undefined);
            }
            start = end + 1;
        }
    }
}

export function thread(db: YueDatabase, conv: string) {
    required(conv);
    const id = stableId('thread', conv);
    db.prepare("INSERT OR IGNORE INTO threads VALUES(?,'owner','qq',?,0)").run(id, conv);
    return id;
}
