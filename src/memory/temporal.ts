import { transaction } from '../db/transaction.js';
import { one, type YueDatabase } from '../domain/types.js';
import { timestamp } from '../domain/time.js';
import { insertCard, type Card } from './repository.js';
import { bindEvidence } from './evidence.js';
import { refreshCardDocument,removeSearchDocument } from './search-projection.js';

export interface SupersedeCardInput {
    oldId: string;
    newCard: Card;
    at: number;
    messageIds: string[];
    effectiveAt?: number;
    reason?: string;
}

export function checkCycles(db: YueDatabase) {
    const cycle = one(db, `WITH RECURSIVE chain(root,id) AS (
 SELECT id,superseded_by FROM memory_cards WHERE superseded_by IS NOT NULL
 UNION SELECT chain.root,c.superseded_by FROM chain JOIN memory_cards c ON c.id=chain.id WHERE c.superseded_by IS NOT NULL)
 SELECT root FROM chain WHERE root=id LIMIT 1`);
    if (cycle.root)
        throw Error('SUPERSESSION_CYCLE');
}

export function supersedeCard(db: YueDatabase, input: SupersedeCardInput) {
    transaction(db, () => {
        const { oldId, newCard, at, messageIds } = input;
        if (oldId === newCard.id)
            throw Error('SUPERSESSION_CYCLE');
        if (!messageIds.length)
            throw Error('MISSING_EVIDENCE');
        const cut = timestamp(input.effectiveAt ?? at);
        insertCard(db, { ...newCard, validFrom: cut });
        for (const id of messageIds)
            bindEvidence(db, newCard.id, id);
        const r = db.prepare(`UPDATE memory_cards SET state='superseded',valid_to=?,superseded_by=?,supersession_reason=?,updated_at=?
 WHERE id=? AND scope=? AND state='active' AND (valid_from IS NULL OR valid_from<?) AND (valid_to IS NULL OR valid_to>?)`).run(cut, newCard.id, input.reason ?? null, at, oldId, newCard.scope, cut, cut);
        if (!r.changes)
            throw Error('INVALID_REPLACEMENT');
        checkCycles(db);
        refreshCardDocument(db,newCard.scope,oldId,at)
        refreshCardDocument(db,newCard.scope,newCard.id,at)
    });
}

type Change={scope:string;cardId:string;at:number}
export type Decision='adopt'|'keep_old'|'dismiss'
export function resolveDisputedCard(db:YueDatabase,{scope,cardId,at,action}:Change & {action:Decision}){
    transaction(db,()=>{
        const c=one(db,`select * from memory_cards where scope=? and id=? and state='disputed'
            and scope in (select id from scopes where kind='owner')`,scope,cardId)
        if(!c.id||!['adopt','keep_old','dismiss'].includes(action)) throw Error('INVALID_DISPUTE')
        if(action!=='adopt'){
            db.prepare("update memory_cards set state='retired',updated_at=? where id=?").run(at,cardId)
            removeSearchDocument(db,scope,'card',cardId)
            return
        }
        const root=one(db,'select old_id from card_conflicts where card_id=?',cardId).old_id??null
        const old=one(db,`with recursive successors(id) as (
            select ? union select m.superseded_by from memory_cards m join successors s on m.id=s.id where m.scope=?
        ) select id from memory_cards where scope=? and state='active'
            and (id in successors or (subject_key=? and predicate_key=? and subject_key<>'' and predicate_key<>''))
            order by (id in successors) desc,created_at desc,id limit 1`,root,scope,scope,c.subject_key,c.predicate_key)
        if(old.id){
            db.prepare(`update memory_cards set state='superseded',valid_to=?,superseded_by=?,updated_at=? where id=?`)
                .run(at,cardId,at,old.id)
            refreshCardDocument(db,scope,old.id,at)
        }
        db.prepare("update memory_cards set state='active',valid_from=?,valid_to=null,updated_at=? where id=?").run(at,at,cardId)
        db.prepare(`update card_conflicts set old_id=? where old_id in (?,?) and card_id in
            (select id from memory_cards where scope=? and state='disputed')`).run(cardId,root,old.id??null,scope)
        checkCycles(db)
        refreshCardDocument(db,scope,cardId,at)
    })
}

export const latestPair=`select p.id previous,n.id current from memory_cards p join memory_cards n
    on n.id=p.superseded_by and n.scope=p.scope join scopes s on s.id=n.scope and s.kind='owner'
    where p.state='superseded' and n.state='active' and n.superseded_by is null
    and not exists(select 1 from memory_cards other where other.superseded_by=n.id and other.id<>p.id)`
export function undoSupersedeCard(db:YueDatabase,{scope,cardId,at}:Change){
    transaction(db,()=>{
        const pair=one(db,latestPair+' and n.scope=? and (p.id=? or n.id=?)',scope,cardId,cardId)
        if(!pair.previous) throw Error('CANNOT_UNDO_SUPERSESSION')
        db.prepare("update memory_cards set state='retired',updated_at=? where id=?").run(at,pair.current)
        db.prepare(`update memory_cards set state='active',valid_to=null,superseded_by=null,
            supersession_reason=null,updated_at=? where id=?`).run(at,pair.previous)
        checkCycles(db)
        refreshCardDocument(db,scope,pair.previous,at)
        removeSearchDocument(db,scope,'card',pair.current)
    })
}
