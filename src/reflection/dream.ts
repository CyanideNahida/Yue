import {randomUUID} from 'node:crypto'
import {transaction} from '../db/transaction.js'
import {day} from '../domain/time.js'
import {one,rows,type Row,type YueDatabase} from '../domain/types.js'
import {normalizedBody} from '../memory/tokenize.js'
import {sanitizeTriggers} from '../memory/triggers.js'
import {polarityConflict} from '../memory/polarity.js'
import {checkCycles} from '../memory/temporal.js'
import {dateOf} from '../compression/guard.js'
import {refreshCardDocument} from '../memory/search-projection.js'

const salience=['routine','care','high_warmth','milestone']
function fragmentKeys(c:Row){
    const keys=['body:'+normalizedBody(c.body)]
    if(c.subject_key?.trim()&&c.predicate_key?.trim())
        keys.push(JSON.stringify([c.subject_key,c.predicate_key]))
    return keys
}
function compatible(a:Row,b:Row){
    const timed=(c:Row)=>c.kind==='event'||c.kind==='commitment'
    if(timed(a)||timed(b)){
        const ta=a.event_at??a.due_at,tb=b.event_at??b.due_at
        if(ta==null||tb==null||
            Math.floor((ta+28800000)/day)!==Math.floor((tb+28800000)/day)) return false
    }
    if(normalizedBody(a.body)===normalizedBody(b.body)) return true
    const older=(a.valid_from??a.created_at)<(b.valid_from??b.created_at)?a:b
    return !polarityConflict(older.body,older===a?b.body:a.body)
}

export function runDreamConsolidation(db:YueDatabase,{scope,asOf}:{scope:string;asOf:number}){
    const startedAt=Date.now()
    return transaction(db,()=>{
        const stats={demoted:0,expired:0,merged:0,promoted:0}
        if(scope==='private_diary'||!one(db,"select id from scopes where id=? and kind!='private_diary'",scope).id) return stats
        // A renewed transient must not pass through the seasonal rule on retry.
        if(!db.prepare(`insert into kv values(?,'dream.last','true',1,?) on conflict(scope,key)
            do update set updated_at=excluded.updated_at,revision=revision+1 where updated_at<excluded.updated_at`)
            .run(scope,asOf).changes) return stats
        const cards=rows(db,`select * from memory_cards where scope=? and state='active' and kind!='persona'
            and created_at<=? and (valid_from is null or valid_from<=?)
            order by pinned desc,coalesce(valid_from,created_at) desc,created_at desc,id`,scope,asOf,asOf)
        const groups=new Map<string,Row[]>()
        for(const c of cards){
            for(const key of fragmentKeys(c)){
                if(!groups.has(key)) groups.set(key,[])
                groups.get(key)!.push(c)
            }
            if(c.pinned||c.importance_tier==='core'||c.salience==='milestone'||c.ttl_kind==='permanent') continue
            const short=c.ttl_kind==='transient_3d'
            if(c.reinforce_count>=(short?2:3)){
                db.prepare('update memory_cards set ttl_kind=?,importance_tier=?,updated_at=? where id=?')
                    .run(short?'seasonal_30d':'permanent',short?c.importance_tier:'core',asOf,c.id)
                stats.promoted++
                continue
            }
            const last=Math.max(c.last_reinforced_at??0,c.last_mention_at??0,c.event_at??0,c.due_at??0,c.created_at)
            if(asOf-last<(short?3:30)*day) continue
            const stability=Math.min(c.stability_days,short?3:14)
            if(c.importance_tier!=='ephemeral'||c.stability_days!==stability){
                db.prepare("update memory_cards set importance_tier='ephemeral',stability_days=?,updated_at=? where id=?")
                    .run(stability,asOf,c.id)
                stats.demoted++
            }
            if(short&&['commitment','event'].includes(c.kind)&&c.resolution_state==='open'&&
                (c.due_at??c.event_at??c.created_at)<=asOf-day){
                db.prepare("update memory_cards set resolution_state='expired',updated_at=? where id=?").run(asOf,c.id)
                stats.expired++
            }
        }

        const copy=db.prepare(`insert into card_evidence(id,card_id,message_id,record_id,evidence_kind,legacy_ref,start_offset,end_offset)
            select ?,?,e.message_id,e.record_id,e.evidence_kind,e.legacy_ref,e.start_offset,e.end_offset
            from card_evidence e where e.id=? and not exists(select 1 from card_evidence w where w.card_id=?
                and w.message_id is e.message_id and w.legacy_ref is e.legacy_ref and w.record_id is e.record_id)`)
        const consumed=new Set<string>()
        for(const winner of cards){
            if(consumed.has(winner.id)) continue
            consumed.add(winner.id)
            const members=[winner]
            // An exact duplicate can supply a key missing on the pinned survivor.
            const keys=new Set(fragmentKeys(winner))
            for(const key of keys){
                for(const loser of groups.get(key)!){
                    // The schema requires a nonempty historical validity interval.
                    if(loser===winner||consumed.has(loser.id)||loser.valid_from>=asOf||
                        !members.every(m=>compatible(m,loser))) continue
                    for(const e of rows(db,'select id from card_evidence where card_id=?',loser.id))
                        copy.run(randomUUID(),winner.id,e.id,winner.id)
                    db.prepare(`update memory_cards set state='superseded',superseded_by=?,
                        supersession_reason='dream_consolidation',valid_to=?,updated_at=? where id=?`)
                        .run(winner.id,asOf,asOf,loser.id)
                    refreshCardDocument(db,scope,loser.id,asOf)
                    consumed.add(loser.id)
                    members.push(loser)
                    for(const next of fragmentKeys(loser)) keys.add(next)
                    stats.merged++
                }
            }
            if(members.length===1) continue
            const triggers=sanitizeTriggers(members.flatMap(m=>JSON.parse(m.triggers_json)))
            const highest=members.reduce((a,b)=>salience.indexOf(a.salience)>=salience.indexOf(b.salience)?a:b)
            // Pinned sorts first, so the winner already has the maximum pin.
            db.prepare('update memory_cards set triggers_json=?,mention_count=?,salience=?,updated_at=? where id=?')
                .run(JSON.stringify(triggers),members.reduce((n,c)=>n+c.mention_count,0),highest.salience,asOf,winner.id)
            refreshCardDocument(db,scope,winner.id,asOf) // also rebuilds entity links
        }
        if(stats.merged) checkCycles(db)
        db.prepare(`insert into kv values(?,'maintenance.stats.dream',?,1,?) on conflict(scope,key)
            do update set value_json=excluded.value_json,revision=revision+1,updated_at=excluded.updated_at`)
            .run(scope,JSON.stringify({logicalDate:dateOf(asOf),startedAt,finishedAt:Date.now(),cardsScanned:cards.length,...stats}),asOf)
        return stats
    })
}
