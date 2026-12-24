import { one } from '../domain/types.js';
import { stableId } from '../domain/identity.js';
import { timestamp } from '../domain/time.js';
import { Reader, thread, required, body } from './reader.js';

export function archive(r: Reader, expected?: string) {
    r.lines((x, record, link) => {
        const id = stableId('archive', required(x.key));
        const previous = one(r.db, `select raw_json from source_links l join source_records s on s.id=l.record_id where target_kind='messages' and target_id=?`, id);
        if (previous.raw_json) {
            if (previous.raw_json !== JSON.stringify(x))
                throw Error('ARCHIVE_CONFLICT');
            link('messages', id);
            return 'DUPLICATE';
        }
        if (expected !== undefined && x.conv !== expected) throw Error('UNKNOWN_OWNER');
        const role = x.from === 'me' ? 'assistant' : x.from === 'user' ? 'user' : 'unknown';
        const ts = timestamp(x.ts);
        r.db.prepare(`INSERT INTO messages(id,scope,thread_id,channel,role,sender_raw,external_id,source_key,body,media_json,occurred_at,received_at)
 VALUES(?,'owner',?,'qq',?,?,?,?,?,?,?,?)`).run(id, thread(r.db, x.conv), role, required(x.from), x.msgId || null, x.key, body(x.text), JSON.stringify(x.media ?? []), ts, ts);
        link('messages', id);
    });
}
