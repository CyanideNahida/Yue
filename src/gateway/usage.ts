import {randomUUID} from 'node:crypto'
import {recordContextSample} from '../context/calibration.js'
import {one,rows,type Row,type YueDatabase} from '../domain/types.js'
import type {Request} from './providers.js'

const count=(...xs:unknown[])=>xs.find((x):x is number=>typeof x==='number' && Number.isSafeInteger(x) && x>=0)??null
export function parseUsage(u:Row={}){
    const hit=count(u.prompt_cache_hit_tokens,u.prompt_tokens_details?.cached_tokens,u.cached_tokens,u.cache_read_input_tokens)
    const write=count(u.cache_creation_input_tokens)
    let input=count(u.prompt_tokens,u.input_tokens)
    // Separate input buckets in Messages-style usage.
    if(u.prompt_tokens==null && input!==null && (u.cache_read_input_tokens!=null || write!==null))
        input+=(count(u.cache_read_input_tokens)??0)+(write??0)
    return {input,hit,miss:input===null||hit===null||hit>input?null:input-hit,write,
        output:count(u.completion_tokens,u.output_tokens),reasoning:count(u.reasoning_tokens,u.completion_tokens_details?.reasoning_tokens,u.output_tokens_details?.reasoning_tokens)}
}
export function peakMultiplier(at:number){
    const d=new Date(at+28800000), h=d.getUTCHours()
    return d.getUTCDay()%6 && ((h>=9&&h<12)||(h>=14&&h<18))?2:1
}
// Local tariff in CNY per million tokens (read, uncached, completion).
const flash=[0.02,1,2] as const
export const prices:Record<string,readonly [number,number,number]>={
    'deepseek-v4.1-flash':flash,'deepseek-flash':flash,'deepseek-v4-pro':[0.1,3,6]
}
export interface Entry {
    handoffHash?:string;nodeHash?:string;prefixHash?:string;throughSeq?:number;estimated?:number;prefixCount?:number;prefixTokens?:number
    scope:string; threadId:string; provider:string; model:string; requestId:string
    turnId:string; step:number; attempt:number; purpose:Request['purpose']; at:number; usage?:Row
}
export function recordUsage(db:YueDatabase,e:Entry){
    const {input,output,hit,write,reasoning,miss}=parseUsage(e.usage)
    const model=e.model.trim().toLowerCase().split('/').at(-1)!
    const p=Object.hasOwn(prices,model)?prices[model]:undefined
    const cost=p && hit!==null && miss!==null && output!==null?
        Math.round((hit*p[0]+miss*p[1]+output*p[2])*peakMultiplier(e.at)):null
    const changes=db.prepare(`insert into usage_ledger values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        on conflict do nothing`).run(randomUUID(),e.scope,e.threadId,e.provider,e.model,e.requestId,e.turnId,e.step,e.attempt,e.purpose,
        input,output,hit,write,reasoning,cost,'CNY',p?'local-v1':null,e.usage?JSON.stringify(e.usage):null,e.at).changes
    if(changes){
        const node=e.nodeHash||e.provider
        const prev=one(db,'select * from cache_events where scope=? and thread_id=? and purpose=? order by rowid desc limit 1',e.scope,e.threadId,e.purpose)
        const key='cache.handoff.'+e.threadId
        const prior=e.handoffHash&&one(db,'select value_json from kv where scope=? and key=?',e.scope,key).value_json
        if(e.handoffHash) db.prepare('insert or replace into kv values(?,?,?,1,?)').run(e.scope,key,JSON.stringify(e.handoffHash),e.at)
        const reason=!prev.id?'首次请求':prev.provider!==node||prev.model!==e.model?'切换模型或节点':
            prev.prefix_hash===(e.prefixHash??null)?'沿用上次的对话开头':e.throughSeq!==undefined&&e.throughSeq>prev.through_seq?'压缩发布新版本':prior&&prior!==JSON.stringify(e.handoffHash)?'近况交接更新':'规则或工具变更'
        db.prepare('insert into cache_events values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),e.scope,e.threadId,e.at,e.model,e.purpose,
            e.prefixHash??null,prev.prefix_hash??null,reason,input,hit,input&&miss!==null?hit!/input:null,node,e.throughSeq??null,e.turnId)
        db.exec('delete from cache_events where rowid <= (select rowid from cache_events order by rowid desc limit 1 offset 400)')
        if(e.prefixHash&&e.estimated&&e.step===0) recordContextSample(db,e.prefixHash+(e.nodeHash??''),e,e.estimated,input,e.prefixCount??0,e.prefixTokens)
    }
    return changes
}
export function getCacheHealth(db:YueDatabase,scope:string){
    const events=rows(db,"select * from cache_events where scope=? and purpose='chat' order by rowid desc",scope)
    const latest=events[0]
    const rounds=new Map<string,Row>()
    for(const e of events){
        if(e.thread_id!==latest?.thread_id) continue
        if(e.model!==latest?.model||e.provider!==latest?.provider) break
        if(!rounds.has(e.turn_id)) rounds.set(e.turn_id,e)
    }
    const last=[...rounds.values()].slice(0,3)
    const warning=last.length===3&&last.every(e=>e.input_tokens>=4096&&e.hit_rate!=null&&e.hit_rate<.2)
    const status=latest?.hit_rate==null?'unknown':latest.change_reason==='首次请求'?'first':'continued'
    const message=warning?'连续三轮缓存命中不足两成，建议检查最近是否切换了模型、节点或修改了规则。':
        !latest?'聊过几轮后，这里会显示缓存情况。':status==='unknown'?'服务商没上报完整的缓存用量。':
        status==='first'?'首次请求，等下次对话再看。':latest.change_reason+' · 本次命中 '+Math.round(latest.hit_rate*100)+'%'
    return {status,warning,message,reason:latest?.change_reason}
}
export function getUsageSummary(db:YueDatabase,q:{scope:string;since?:number;until?:number;turnId?:string}){
    const data=rows(db,`select purpose,count(*) calls,sum(cached_input_tokens) hit,
        sum(case when input_tokens>=cached_input_tokens then input_tokens-cached_input_tokens end) miss,
        sum(case when cached_input_tokens is null then input_tokens end) unknown,
        sum(output_tokens) output,sum(reasoning_tokens) reasoning,sum(cost_micros) cost,
        count(*)-count(cost_micros) unpriced,count(*)-count(input_tokens) missingInput,
        count(case when input_tokens>=cached_input_tokens and input_tokens>0 then 1 end) cacheSamples,
        sum(case when input_tokens>=cached_input_tokens then cached_input_tokens end) knownHit
        from usage_ledger where scope=? and occurred_at>=? and occurred_at<? and (? is null or turn_id=?) group by purpose`,
        q.scope,q.since??0,q.until??Number.MAX_SAFE_INTEGER,q.turnId??null,q.turnId??null)
    function summarize(rs:Row[]){
        const sum=(key:string)=>rs.reduce<number>((a,r)=>a+(r[key]??0),0)
        const known=(key:string)=>rs.some(r=>r[key]!=null)?sum(key):null
        const total=sum('knownHit')+sum('miss')
        return {calls:sum('calls'),hit:known('hit'),miss:known('miss'),unknown:sum('unknown'),missingInput:sum('missingInput'),
            output:known('output'),reasoning:known('reasoning'),cacheSamples:sum('cacheSamples'),cacheHitRate:total?sum('knownHit')/total:null,
            pricedCalls:sum('calls')-sum('unpriced'),knownCostCny:known('cost')===null?null:sum('cost')/1e6,
            costCny:sum('unpriced')?null:sum('cost')/1e6,unpriced:sum('unpriced')}
    }
    return {...summarize(data),byPurpose:Object.fromEntries(data.map(r=>[r.purpose,summarize([r])]))}
}
