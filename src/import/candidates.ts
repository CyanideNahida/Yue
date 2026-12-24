import { stableId } from '../domain/identity.js';
import { timestamp } from '../domain/time.js';
import { Reader, required, body } from './reader.js';

export function candidates(r: Reader) {
    r.lines((x, record, link) => {
        const key = stableId('candidate', x.conv, x.from, x.ts, x.text, x.reason, x.type);
        const n = r.counts.get(key) ??
            0;
        const id = stableId('candidate', key, n);
        r.db.prepare(`INSERT INTO candidates(id,scope,record_id,conversation_key,sender_raw,body,reason,kind,occurred_at)
 VALUES(?,'owner',?,?,?,?,?,?,?)`).run(id, record, required(x.conv), required(x.from), body(x.text), x.reason ?? null, x.type || null, timestamp(x.ts));
        link('candidates', id);
        r.counts.set(key, n + 1);
    });
}
