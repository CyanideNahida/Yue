import { Reader, body } from './reader.js';
import { stableId, hash } from '../domain/identity.js';
import { one, type Row } from '../domain/types.js';
import { timestamp } from '../domain/time.js';

export function continuity(r: Reader, x: Row) {
    if (!x || Array.isArray(x) || typeof x !== 'object')
        throw Error('INVALID_ROOT');
    r.record('/', x, (record, link) => {
        let unresolved = false;
        for (const [k, v] of Object.entries(x)) {
            const key = k === 'basePersona' ? 'legacy.basePersona' : 'continuity.' + k;
            const time = k.startsWith('handoff') ? x.handoffAt : k === 'mood' ? x.moodAt : x.updatedAt;
            r.db.prepare("insert into kv values('owner',?,?,1,?)").run(key, JSON.stringify(v), timestamp(time ?? 0));
            link('kv', key);
            if (k === 'ongoing')
                for (const item of v) {
                    const card = one(r.db, 'select id from memory_cards where legacy_id=?', item.cardId);
                    if (!card.id)
                        unresolved = true;
                }
            if (k === 'handoff' || k === 'handoffShort') {
                const id = stableId('episode', k);
                r.db.prepare(`insert into episodes(id,scope,kind,title,body,started_at,source_record_id,content_hash,created_at)
 values(?,'owner','handoff','legacy_unverified',?,?,?,?,?)`).run(id, body(v), x.handoffAt ?? null, record, hash(v), time ?? 0);
                link('episodes', id);
            }
        }
        if (unresolved)
            return 'UNRESOLVED_ONGOING';
    });
}
