import { rows, type YueDatabase } from '../domain/types.js';
import { stableId } from '../domain/identity.js';

export function bindEvidence(db: YueDatabase, card: string, message: string) {
    if(message.startsWith('in:')||message.startsWith('out:')){
        const source=message.startsWith('in:')?
            "select thread_id from qq_incoming where thread_id=json_extract(?,'$[0]') and identity=json_extract(?,'$[1]')":
            "select thread_id from deliveries where delivery_id=? and scope='owner' and channel='qq' and action='message' and state='confirmed'"
        const args=message.startsWith('in:')?[message.slice(3),message.slice(3)]:[message.slice(4)]
        if(db.prepare(`insert into card_evidence(id,card_id,legacy_ref,evidence_kind)
            select ?,c.id,?,'qq_speech' from memory_cards c where c.id=? and c.scope='owner'
            and exists(select 1 from (${source}) s join threads t on t.id=s.thread_id where t.scope=c.scope)`)
            .run(stableId('evidence',card,message),message,card,...args).changes) return
    }
    const result = db.prepare(`INSERT INTO card_evidence(id,card_id,message_id,evidence_kind)
 SELECT ?,c.id,m.id,'message' FROM memory_cards c JOIN messages m ON c.scope=m.scope WHERE c.id=? AND m.id=?`).run(stableId('evidence', card, message), card, message);
    if (!result.changes)
        throw Error('INVALID_EVIDENCE');
}

export function evidenceIds(db: YueDatabase, card: string, scope: string, thread: string) {
    return rows(db, `SELECT e.id FROM card_evidence e
 LEFT JOIN messages m ON m.id=e.message_id LEFT JOIN source_records r ON r.id=e.record_id
 WHERE e.card_id=? AND (e.message_id IS NULL OR (m.scope=? AND m.thread_id=?))
 AND (e.record_id IS NULL OR r.scope=?) ORDER BY e.id`, card, scope, thread, scope).map(r => String(r.id));
}
