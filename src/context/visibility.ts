import {safe as safeMemory} from '../domain/safe-memory.js'
import {one,rows,type YueDatabase} from '../domain/types.js'
import {hash} from '../domain/identity.js'
import {redact,sensitive} from '../domain/sensitive.js'
import type {recallWithTrace,Omission} from '../memory/recall.js'
import {transaction} from '../db/transaction.js'
import {estimateTokens} from './budget.js'

export function visibility(db:YueDatabase,scope:string,thread:string,snapshot:{id:string}[]){
    const recent=rows(db,`select distinct json_extract(j.value,'$.id') id from
        (select selected_json from recall_traces where scope=? and thread_id=? and invalidated=0 order by id desc limit 12) t,
        json_each(t.selected_json) j`,scope,thread)
    return {visibleCardIds:new Set(snapshot.map(c=>c.id)),recentlyInjectedIds:new Set<string>(recent.map(r=>r.id))}
}

export const reasons:Record<Omission,string>={
    already_visible:'已在常驻记忆里',repeat_cooldown:'刚想起过，先缓几轮',weak:'关联还不够强',
    duplicate:'和另一条重复',quota:'这轮条数已满',budget:'这轮对话太长，先留到下次'
}
type Result=ReturnType<typeof recallWithTrace>
export type RecallDetail={via?:string;matchSource?:Result['selected'][number]['matchSource'];gate?:string;terms?:string[];timeLabel?:string;rank?:number;evidence?:number;omission?:Omission}
export function recordRecall(db:YueDatabase,scope:string,thread:string,at:number,text:string,
    result:Result,hits:{id:string;body:string}[]){
    if(!one(db,"select 1 ok from scopes where id=? and kind in ('owner','group','public')",scope).ok) return
    const selected=result.selected.filter(m=>hits.some(h=>h.id===m.id))
        .map(({id,rank,evidence,terms,time,matchSource,via})=>({id,rank,evidence,terms,time,matchSource,
            via:via?.startsWith('entity:')&&safeMemory(via.slice(7))?via:undefined}))
    const omitted=result.omitted.slice(0,64)
    for(const m of result.selected) if(!hits.some(h=>h.id===m.id)&&!omitted.some(o=>o.id===m.id)) omitted.unshift({id:m.id,reason:'budget',terms:m.terms})
    const safe=(s:string)=>sensitive(s)?hash(s):s
    const encode=(items:{id:string;terms:string[]}[])=>JSON.stringify(items.map(m=>({...m,id:safe(m.id),
        terms:m.terms.filter(w=>safeMemory(w))})))
    return transaction(db,()=>{
        const trace=db.prepare(`insert into recall_traces(scope,thread_id,at,query_digest,gate,selected_json,omitted_json,estimated_tokens)
            values(?,?,?,?,?,?,?,?)`).run(scope,thread,at,hash(redact(text)),result.gate,encode(selected),encode(omitted),
            hits.reduce((n,h)=>n+estimateTokens(h.body),0))
        db.prepare('delete from recall_traces where scope=? and id <= (select id from recall_traces where scope=? order by id desc limit 1 offset 300)').run(scope,scope)
        return Number(trace.lastInsertRowid)
    })
}

export function invalidateRecallTrace(db:YueDatabase,traceId:number){
    db.prepare('update recall_traces set invalidated=1 where id=?').run(traceId)
}
