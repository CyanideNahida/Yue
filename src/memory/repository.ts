import {classifySalience,type Salience,type TtlKind} from './salience.js'
import {syncCardEntities} from './entities.js'
import {transaction} from '../db/transaction.js'
import {defaultRemindWindow,parseDueAt,type ResolutionState} from './prospective.js'
import {classifyTier,type Tier} from './retention.js'
import {sanitizeTriggers} from './triggers.js'
import type { YueDatabase } from '../domain/types.js';
import { hash } from '../domain/identity.js';
import { timestamp } from '../domain/time.js';

export interface Card {
    id: string;
    scope: string;
    kind: string;
    body: string;
    createdAt: number;
    triggers?: string[];
    topic?: string;
    subjectKey?: string;
    importance?: number;
    pinned?: boolean;
    importanceTier?: Tier;
    salience?: Salience;
    ttlKind?: TtlKind;
    stabilityDays?: number;
    lastReinforcedAt?: number;
    reinforceCount?: number;
    validFrom?: number;
    validTo?: number;
    eventAt?: number | undefined;
    dueAt?: number;
    remindWindowStart?: number;
    remindWindowEnd?: number;
    resolutionState?: ResolutionState;
    stage?: string;
}

export function insertCard(db: YueDatabase, c: Card) {
    const {importanceTier,stabilityDays}=classifyTier(c)
    const {salience,ttlKind}=classifySalience({...c,importanceTier})
    const scheduled=c.kind==='event'||c.kind==='commitment'
    const inferred=scheduled&&c.dueAt==null ? c.eventAt??parseDueAt(c.body,c.createdAt) : undefined
    const due=c.dueAt??(inferred!=null&&inferred>c.createdAt?inferred:null)
    const window=due==null?undefined:defaultRemindWindow(timestamp(due),c.createdAt,c.body)
    transaction(db,()=>{
        db.prepare(`INSERT INTO memory_cards(subject_key,id,scope,kind,body,created_at,updated_at,topic,importance,pinned,valid_from,valid_to,legacy_stage,source_digest,event_at,triggers_json,
 importance_tier,stability_days,last_reinforced_at,reinforce_count,due_at,remind_window_start,remind_window_end,resolution_state,salience,ttl_kind)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(c.subjectKey??null,c.id, c.scope, c.kind, c.body, timestamp(c.createdAt), c.createdAt, c.topic ?? '', c.importance ?? 0.5, Number(!!c.pinned), c.validFrom ?? c.createdAt, c.validTo ?? null, c.stage ?? null, hash(c.body), c.eventAt == null ? null : Math.sign(c.eventAt)*timestamp(Math.abs(c.eventAt)), JSON.stringify(sanitizeTriggers(c.triggers)),
 importanceTier,stabilityDays,timestamp(c.lastReinforcedAt??c.createdAt),c.reinforceCount??0,due,c.remindWindowStart??window?.remindWindowStart??null,
 c.remindWindowEnd??window?.remindWindowEnd??null,c.resolutionState??'open',salience,ttlKind);
        syncCardEntities(db,c.scope,c.id)
    })
}
export const ongoingSQL = `EXISTS(SELECT 1 FROM kv k,json_each(k.value_json) j WHERE k.scope=c.scope AND k.key='continuity.ongoing'
 AND json_extract(j.value,'$.cardId')=coalesce(c.legacy_id,c.id) AND json_extract(j.value,'$.done')=0)`;
