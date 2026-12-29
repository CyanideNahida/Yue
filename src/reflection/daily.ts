import {mentionedCommitmentIds,markCommitmentState} from '../memory/prospective.js'
import {speechOnly,ownerConversation} from './evidence.js'
import {randomUUID} from 'node:crypto'
import {one,rows,type YueDatabase,type Row} from '../domain/types.js'
import {resolveScope} from '../domain/policy.js'
import {shanghai} from '../domain/time.js'
import {transaction} from '../db/transaction.js'
import {active,buildContext,publish,type ContextInput} from '../context/builder.js'
import {anchorHandoffTime,handoffPrompt,parseHandoff,rolloverHandoff,structuredHandoff} from '../memory/handoff.js'
import {dateOf,factPrompt,saveFacts,safe} from '../compression/guard.js'
import {request} from '../gateway/client.js'
import type {Models} from '../gateway/providers.js'
import {diary,ownerDesktop,addEpisode} from '../core/tools.js'
import {buildSnapshot} from '../memory/snapshot.js'
import {runDreamConsolidation} from './dream.js'

type Input=ContextInput&Models
async function ask(db:YueDatabase,q:Input,content:string){
    const {scope}=resolveScope(db,q)
    const result=await request(db,q.background??q.provider,{scope,threadId:q.threadId,turnId:randomUUID(),asOf:q.asOf,
        purpose:'reflection',step:0,messages:[{role:'user',content}],...(q.signal?{signal:q.signal}:{})})
    return JSON.parse(result.content) as Row
}
function rollover(db:YueDatabase,q:Input,scope:string){
    if(q.asOf<shanghai(dateOf(q.asOf),'23:20')) return false
    const last=one(db,"select updated_at from kv where scope=? and key='dream.last'",scope)
    if(!last.updated_at||last.updated_at<shanghai(dateOf(q.asOf),'23:20'))
        runDreamConsolidation(db,{scope,asOf:q.asOf})
    const base=active(db,q)
    if(!base.id||base.created_at>q.asOf) return false
    const current=JSON.parse(base.handoff_json).handoff
    if(typeof current!=='string'||!current.trim()) return false
    const resolved=new Set<string>()
    if(scope==='owner'&&parseHandoff(current).commitments){
        const cards=rows(db,`select body,due_at,valid_from from memory_cards
            where scope=? and kind='commitment' and state='active' and resolution_state in ('done','expired')
            and updated_at<=?`,scope,q.asOf)
        for(const card of cards){
            // Bind recurring reminders to the original occurrence, never to the rollover date.
            const body=anchorHandoffTime(card.body,card.valid_from).trim()
            if(!body) continue
            resolved.add(card.due_at!=null&&!/\d{4}-\d\d-\d\d/.test(body)?dateOf(card.due_at)+' '+body:body)
        }
    }
    const next=rolloverHandoff(current,q.asOf,resolved)
    if(next.changed) publish(db,q,base,base.through_seq,next.handoff)
    return next.changed
}
function finishReflection(db:YueDatabase,q:Input,scope:string,startedAt:number,cardsCreated?:number){
    const rolloverChanged=rollover(db,q,scope)
    // A retry may retire a late reminder after the scheduled summary was saved.
    if(cardsCreated===undefined&&!rolloverChanged) return
    const key='maintenance.stats.reflection.'+q.threadId,logicalDate=dateOf(q.asOf)
    if(cardsCreated===undefined){
        const saved=one(db,'select value_json from kv where scope=? and key=?',scope,key)
        const previous=JSON.parse(saved.value_json??'null')
        if(previous?.logicalDate===logicalDate){
            startedAt=previous.startedAt
            cardsCreated=previous.cardsCreated
        }
    }
    const stats={logicalDate,startedAt,finishedAt:Date.now(),cardsCreated:cardsCreated??0,rolloverChanged}
    db.prepare('insert or replace into kv values(?,?,?,1,?)').run(scope,key,JSON.stringify(stats),q.asOf)
}
function reflectionScope(db:YueDatabase,q:Input){
    const {scope,desktop}=resolveScope(db,q)
    if(!desktop&&(scope!=='owner'||!/^qq:private:\d+$/.test(q.threadId))) throw Error('ACCESS_DENIED')
    return scope
}
export async function runDailyReflection(db:YueDatabase,q:Input&{force?:boolean}){
    const scope=reflectionScope(db,q),date=dateOf(q.asOf),key='reflection.'+q.threadId+'.'+date
    if(!q.force&&q.asOf<shanghai(date,'23:20')) return []
    const startedAt=Date.now()
    if(one(db,'select 1 done from kv where scope=? and key=?',scope,key).done){
        finishReflection(db,q,scope,startedAt)
        return []
    }
    const qq=q.threadId.startsWith('qq:')
    const outside=qq?[]:rows(db,`select body from messages where scope=? and thread_id=? and occurred_at between ? and ?
        and role='tool'`,scope,q.threadId,shanghai(date),q.asOf).map(m=>String(m.body))
    const raw=qq?[]:rows(db,`select id,turn_id,role,body,occurred_at from messages where scope=? and thread_id=? and occurred_at between ? and ?
        and role in ('user','assistant') and json_type(metadata_json,'$.tool_calls') is null
        and coalesce(json_extract(metadata_json,'$.failed'),0)=0 order by seq`,scope,q.threadId,shanghai(date),q.asOf)
    const source=qq?ownerConversation(db,q.threadId,shanghai(date),q.asOf):raw
    if(!source.length){
        finishReflection(db,q,scope,startedAt,0)
        if(!q.force) db.prepare("insert or replace into kv values(?,?,?,1,?)")
            .run(scope,'empty.'+key,JSON.stringify({checkedAt:q.asOf,latestAt:null}),q.asOf)
        return []
    }
    db.prepare('delete from kv where scope=? and key=?').run(scope,'empty.'+key)
    const categories=['今天新增','今天修正','明天要记得']
    const result=await ask(db,q,'仅返回 JSON。'+factPrompt+'每条增加 category，以下每类最多一条。'+JSON.stringify({categories,source}))
    if(!Array.isArray(result.facts)) throw Error('INVALID_REFLECTION')
    const facts=categories.map(c=>result.facts.find((f:Row)=>f?.category===c)).filter(Boolean)
    return transaction(db,()=>{
        if(!db.prepare('insert into kv values(?,?,?,1,?) on conflict do nothing').run(scope,key,'true',q.asOf).changes) return []
        // saveFacts also returns reinforced cards. Count new rows only.
        const count=()=>one(db,'select count(*) n from memory_cards where scope=?',scope).n
        const before=count()
        const ids=saveFacts(db,scope,q.asOf,source,facts,outside)
        const now=Date.now()
        if(scope==='owner'&&now>q.asOf&&ids.length){
            const promises=rows(db,`select id,body,valid_from from memory_cards where scope='owner'
                and kind='commitment' and state='active' and resolution_state='open' and due_at is not null
                and created_at=? and id in (select value from json_each(?))`,q.asOf,JSON.stringify(ids))
                .map(c=>({id:String(c.id),body:String(c.body),from:Number(c.valid_from)}))
            if(promises.length){
                const sent=rows(db,`select updated_at,json_extract(payload_json,'$.text') text from deliveries
                    where scope='owner' and thread_id=? and state='confirmed' and action='message'
                    and updated_at>? and updated_at<=?`,q.threadId,Math.min(...promises.map(c=>c.from)),now)
                for(const m of sent) if(typeof m.text==='string')
                    for(const cardId of mentionedCommitmentIds(m.text,promises.filter(c=>c.from<m.updated_at)))
                        markCommitmentState(db,{scope,cardId,state:'mentioned',at:now})
            }
        }
        for(const id of ids){
            const card=one(db,"select body from memory_cards where id=? and state='active'",id)
            if(card.body) addEpisode(db,scope,q.threadId,'reflection',card.body,q.asOf)
        }
        finishReflection(db,q,scope,startedAt,count()-before)
        return ids
    })
}
export async function bootstrapHandoff(db:YueDatabase,q:Input){
    const {scope}=resolveScope(db,q)
    const {base,view}=buildContext(db,q)
    const archive=rows(db,`select id,role,channel,turn_id,metadata_json,body,occurred_at from messages where scope=? and thread_id=?
        and occurred_at<=? order by occurred_at desc,seq desc limit 100`,scope,q.threadId,q.asOf).reverse()
    const legacy=ownerDesktop(db,q)?rows(db,"select body from episodes where scope=? and kind='legacy_memory' and thread_id is null order by created_at desc limit 10",scope):[]
    const data={archive:q.target==='qq-reserved2'?speechOnly(db,q.threadId,archive,true):archive,legacy,diary:diary(db,q),cards:buildSnapshot(db,q).items}
    const {handoff:raw}=await ask(db,q,'基于近期原文、公开随笔和活跃卡重新生成叙事交接，返回 JSON 对象，字段 handoff 为字符串。'+handoffPrompt+'北京时间 '+dateOf(q.asOf)+'。'+JSON.stringify(data))
    const handoff=structuredHandoff(raw??'',q.asOf,{fallback:view.handoff})
    if(!safe(JSON.stringify(raw))||!safe(handoff)) throw Error('INVALID_HANDOFF')
    return publish(db,q,base,base.through_seq,handoff)
}


export const retryMinutes=[1,5,15,30,60]
export function resetSummaryRetries(db:YueDatabase){
    db.exec("delete from kv where scope='owner' and key glob 'reflection.*.????-??-??.retry'")
}
export async function scheduledSummary(db:YueDatabase,q:Input,now=Date.now){
    const key='reflection.'+q.threadId+'.'+dateOf(q.asOf),retry=key+'.retry'
    // A manual reflection may precede 23:20, or a timed plan may end after it.
    function alreadySummarized(){
        finishReflection(db,q,reflectionScope(db,q),Date.now())
        return true
    }
    if(one(db,"select 1 ok from kv where scope='owner' and key=?",key).ok) return alreadySummarized()
    const empty=one(db,"select updated_at from kv where scope='owner' and key=?",'empty.'+key)
    if(empty.updated_at!=null){
        const from=Math.max(shanghai(dateOf(q.asOf)),empty.updated_at+1)
        if(from>q.asOf) return alreadySummarized()
        const fresh=q.threadId.startsWith('qq:')?ownerConversation(db,q.threadId,from,q.asOf).length:
            one(db,"select 1 ok from messages where scope='owner' and thread_id=? and occurred_at between ? and ? limit 1",q.threadId,from,q.asOf).ok
        if(!fresh) return alreadySummarized()
    }
    const today=JSON.stringify(dateOf(now()))
    const r=one(db,"select revision,updated_at from kv where scope='owner' and key=? and value_json=?",retry,today)
    const failures=Number(r.revision??0)
    if(failures>retryMinutes.length) return true
    if(r.updated_at>now()) return false
    try{
        await runDailyReflection(db,q)
        db.prepare("delete from kv where scope='owner' and key=?").run(retry)
        return true
    }catch{
        if(!q.signal?.aborted) db.prepare("insert or replace into kv values('owner',?,?,?,?)")
            .run(retry,today,failures+1,now()+(retryMinutes[failures]??0)*60000)
        return false
    }
}

// Recheck wall time after suspend and clock changes. Only explicitly bound owner threads qualify.
export function scheduleDailyReflection(db:YueDatabase,options:()=>Input & {ownerQQ:string},
    enqueue:(job:()=>Promise<void>)=>Promise<void>,now=()=>Date.now()){
    const stop=new AbortController()
    let busy=false,lastDay=dateOf(now()),yesterdayDone=false
    async function tick(){
        const at=now(),date=dateOf(at)
        if(busy||stop.signal.aborted) return
        if(lastDay!==date){lastDay=date;yesterdayDone=false}
        const tonight=at>=shanghai(date,'23:20')
        if(yesterdayDone&&!tonight) return
        busy=true
        try{
            await enqueue(async()=>{
                if(stop.signal.aborted||dateOf(now())!==date) return
                const q=options()
                async function summarize(asOf:number){
                    let done=true
                    for(const threadId of [q.threadId,'qq:private:'+q.ownerQQ]){
                        if(stop.signal.aborted) return false
                        if(!one(db,"select 1 ok from threads where scope='owner' and id=?",threadId).ok) continue
                        if(!await scheduledSummary(db,{...q,threadId,target:threadId===q.threadId?'desktop':'qq-reserved2',asOf,signal:stop.signal},now)) done=false
                    }
                    return done
                }
                if(!yesterdayDone) yesterdayDone=await summarize(shanghai(date)-1)
                if(tonight) await summarize(at)
            })
        }finally{busy=false}
    }
    const poll=()=>void tick().catch(()=>{})
    const timer=setInterval(poll,60000)
    const deadline=shanghai(dateOf(now()),'23:20')
    const first=setTimeout(()=>{
        if(stop.signal.aborted) return
        poll()
        exact=setInterval(poll,86400000)
        exact.unref()
    },deadline+(deadline<=now()?86400000:0)-now())
    let exact:NodeJS.Timeout|undefined
    first.unref()
    timer.unref()
    if(now()>=deadline) poll()
    return {tick,reset(){yesterdayDone=false},close(){clearInterval(timer);clearTimeout(first);clearInterval(exact);stop.abort()}}
}
