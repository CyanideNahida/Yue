import {classifySalience} from '../memory/salience.js'
import {classifyTier} from '../memory/retention.js'
import { stableId, hash } from '../domain/identity.js';
import { timestamp } from '../domain/time.js';
import { one, rows, type Row, type YueDatabase } from '../domain/types.js';
import { Reader, required, body } from './reader.js';

export function cards(r: Reader, data: Row, incremental=false) {
    if (!Array.isArray(data.cards))
        throw Error('INVALID_ROOT');
    data.cards.forEach((x: Row, i: number) => r.record('/cards/' + i, x, (record, link) => {
        const id = stableId('card', required(x.id)), mentions = x.mentionTimes ?? [];
        if (incremental) {
            const prior=one(r.db,'select source_digest from memory_cards where id=?',id);
            if (prior.source_digest===hash(JSON.stringify(x))) { link('memory_cards',id); return 'DUPLICATE'; }
            if (prior.source_digest || one(r.db,"select 1 seen from source_links where target_kind='memory_cards' and target_id=?",id).seen)
                throw Error('CARD_VERSION_CONFLICT');
            if (x.deleted || x.revoked || x.expired || x.expiresAt || ['deleted','expired','retired','revoked'].includes(x.state)) throw Error('INACTIVE_CARD');
        }
        const raw = x.supersededBy ?? null;
        if (raw !== null && typeof raw !== 'string')
            throw Error('INVALID_MARKER');
        const {importanceTier,stabilityDays}=classifyTier({kind:x.type,pinned:!!x.pinned})
        const text=body(x.text)
        const {salience,ttlKind}=classifySalience({kind:x.type,body:text,pinned:!!x.pinned,importanceTier})
        r.db.prepare(`INSERT INTO memory_cards(id,scope,legacy_id,kind,topic,body,state,legacy_stage,legacy_heat,pinned,created_at,updated_at,last_mention_at,mention_count,supersession_raw,source_digest,importance_tier,stability_days,last_reinforced_at,salience,ttl_kind)
 VALUES(?,'owner',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, x.id, x.type, x.topic ?? '', text, raw ? 'retired' : 'active', x.stage ?? null, x.heat ?? null, +!!x.pinned, timestamp(x.createdAt), timestamp(x.updatedAt), x.lastMentionAt == null ? null : timestamp(x.lastMentionAt), mentions.length, raw, hash(JSON.stringify(x)),
 importanceTier,stabilityDays,timestamp(x.lastMentionAt??x.createdAt),salience,ttlKind);
        link('memory_cards', id);
        mentions.forEach((n: number, j: number) => r.db.prepare('INSERT INTO card_mentions VALUES(?,?,?)').run(id, j, timestamp(n)));
        const refs = [...(x.sourceRefs ?? [])];
        if (x.source != null)
            refs.push(x.source);
        if (!refs.length)
            refs.push(null);
        refs.forEach((ref, j) => r.db.prepare(`INSERT INTO card_evidence(id,card_id,record_id,evidence_kind,legacy_ref) VALUES(?,?,?,'legacy',?)`).run(stableId('ref', id, j), id, record, ref));
    }));
}

const retirementMarkers = new Set(['refine:pruned', 'promote:junk']);

export function resolveCards(db: YueDatabase) {
    for (const c of rows(db, "select * from memory_cards where state='retired'")) {
        const target = one(db, 'select id from memory_cards where legacy_id=?', c.supersession_raw);
        if (target.id && target.id !== c.id)
            db.prepare("update memory_cards set state='superseded',superseded_by=? where id=?").run(target.id, c.id);
        else if (!retirementMarkers.has(c.supersession_raw))
            db.prepare(`update source_records set issue_code='UNRESOLVED_SUPERSESSION' where id in (select record_id from source_links where target_id=?)`).run(c.id);
    }
}
