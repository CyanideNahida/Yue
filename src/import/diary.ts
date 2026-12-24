import { Reader, decode } from './reader.js';
import { stableId, hash } from '../domain/identity.js';
import { shanghai } from '../domain/time.js';

export function diary(r: Reader) {
    const text = decode(r.raw), offset = r.raw.length - Buffer.byteLength(text);
    const marks = [...text.matchAll(/^#{1,6}[ \t]+(\d{4}-\d\d-\d\d|\d\d:\d\d)(?=\s|$).*$/gm)];
    let start = 0, date = '', time = '';
    const counts = new Map<string, number>();
    function emit(end: number) {
        if (start >= end)
            return;
        const content = decode(r.raw.subarray(start, end));
        const title = [date, time].filter(Boolean).join(' ');
        const n = counts.get(title) ??
            0;
        counts.set(title, n + 1);
        r.record('bytes:' + start + ':' + end, { date, time, n }, (record, link) => {
            const id = stableId(r.file.kind, r.file.path, date, time, n);
            const when = date ? shanghai(date, time || undefined) : null;
            r.db.prepare(`insert into episodes(id,scope,kind,title,body,started_at,source_record_id,content_hash,created_at)
 values(?,?,?,?,?,?,?,?,?)`).run(id, r.scope, r.file.kind, title, content, when, record, hash(content), when ?? 0);
            link('episodes', id);
        });
        start = end;
    }
    for (const m of marks) {
        const pos = m.index === 0 ? 0 : offset + Buffer.byteLength(text.slice(0, m.index));
        emit(pos);
        if ((m[1]!).includes('-')) {
            date = m[1]!;
            time = '';
        }
        else
            time = m[1]!;
    }
    emit(r.raw.length);
}
