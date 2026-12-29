import {one,rows,type Row,type YueDatabase} from '../domain/types.js'
import {resolveScope} from '../domain/policy.js'
import {redact} from '../domain/sensitive.js'
import {day,shanghai,timestamp} from '../domain/time.js'
import type {Access} from '../core/tools.js'
import {relativeTime} from './relative-time.js'
import {matchCenteredExcerpt} from './excerpt.js'
import {recall,type Match} from './recall.js'
import {searchableMessage} from './search-projection.js'

type Dates={fromDate?:string;toDate?:string;limit?:number}
type Query=Access & {recallSecrets?:readonly string[]}
type Catalog=Dates & {text:string;kind?:'all'|'card'|'episode'|'message'}
type Expand={id:string;radius?:number;offset?:number}
const stamp=(at:number)=>new Date(at+28800000).toISOString().slice(0,16).replace('T',' ')
const size=(v:unknown)=>JSON.stringify(v).length
function invalid():never{throw Error('INVALID_TOOL')}
function bounds(q:Query,o:Dates,timeline=false){
    const now=timestamp(q.asOf)
    const parse=(s:string)=>{
        if(typeof s!=='string'||!/^\d{4}-\d\d-\d\d$/.test(s)) invalid()
        try{return shanghai(s)}catch{return invalid()}
    }
    const last=o.toDate===undefined?shanghai(stamp(now).slice(0,10)):parse(o.toDate)
    const start=o.fromDate===undefined?(timeline?last-6*day:-8640000000000000):parse(o.fromDate)
    if((o.toDate!==undefined&&start>last)||timeline&&(start>last||last-start>=90*day)) invalid()
    const n=o.limit===undefined?(timeline?10:4):o.limit
    if(!Number.isInteger(n)) invalid()
    return {start,end:Math.min(now,last+day-1),limit:Math.max(1,Math.min(n,timeline?20:8))}
}
export function ownerDesktop(db:YueDatabase,q:Access){
    const {scope,desktop}=resolveScope(db,q)
    return desktop && !!one(db,"select id from scopes where id=? and kind='owner'",scope).id
}
export function ownerAccess(db:YueDatabase,q:Access){
    const {scope}=resolveScope(db,q)
    return ownerDesktop(db,q)||scope==='owner'&&/^qq:private:\d+$/.test(q.threadId)
}
const valid=`scope=? and thread_id=? and occurred_at<=? and ${searchableMessage}
    and coalesce(json_extract(metadata_json,'$.failed'),0)=0 and json_type(metadata_json,'$.tool_calls') is null`
const cardFilter=`scope=? and created_at<=? and (event_at is null or event_at<=?)
    and (valid_from is null or valid_from<=?) and (valid_to is null or valid_to>?)`
const episodeFilter=`scope=? and (thread_id is null or thread_id=?) and created_at<=?
    and (started_at is null or started_at<=?) and kind!='private_diary' and (kind!='diary' or ?=1)
    and id not in (select id from invalid_episodes)`
const rollFilter=`scope=? and thread_id=? and state='active' and created_at<=? and period_start<=?`
function context(db:YueDatabase,q:Query){
    const {scope}=resolveScope(db,q),at=timestamp(q.asOf)
    const msg=[scope,q.threadId,at]
    return {scope,msg,card:[scope,at,at,at,at],ep:[...msg,at,+ownerDesktop(db,q)],roll:[...msg,at]}
}
function dialogue(m:Row){
    if(m.role==='user'&&/^\s*\[/.test(m.body)){
        try{
            const batch=JSON.parse(m.body)
            if(Array.isArray(batch)&&batch.length&&batch.every(x=>typeof x?.text==='string'))
                return batch.filter(x=>!x.private&&!x.tool_calls&&(!x.role||x.role==='user'))
                    .map(x=>x.text||'[附件]').join('\n')
        }catch{/* plain text */}
    }
    return String(m.body)
}

// Only count pointers that resolve to visible speech. Prefer a real message sequence.
function evidence(db:YueDatabase,q:Query,scope:string,id:string){
    return one(db,`with refs as (select message_id,legacy_ref from card_evidence where card_id=?),
    anchors as (
        select id,seq,role,body,occurred_at from messages join refs on id=message_id where ${valid}
        union all
        select legacy_ref,null,'user',body,occurred_at from qq_incoming join refs
        on legacy_ref='in:'||json_array(thread_id,identity) where thread_id=? and occurred_at<=? and ?='owner'
        union all
        select legacy_ref,null,'assistant',json_extract(payload_json,'$.text'),updated_at from deliveries join refs
        on legacy_ref='out:'||delivery_id where scope=? and thread_id=? and channel='qq' and action='message'
        and state='confirmed' and updated_at<=? and created_at<=? and coalesce(confirmed_at,updated_at)<=?
        and json_type(payload_json,'$.text')='text')
        select *,count(*) over() n from anchors order by seq is null,occurred_at desc,id limit 1`,
        id,scope,q.threadId,q.asOf,q.threadId,q.asOf,scope,scope,q.threadId,q.asOf,q.asOf,q.asOf)
}
export function catalogSearch(db:YueDatabase,q:Query,o:Catalog,matches?:Match[]){
    const c=context(db,q),{start,end,limit}=bounds(q,o)
    const kind=o.kind===undefined?'all':o.kind
    if(typeof o.text!=='string'||!['all','card','episode','message'].includes(kind)) invalid()
    const hits=matches??recall(db,{...q,text:o.text,mode:'current',limit},{manual:true,catalog:{kind,start,end}})
    const result:Row[]=[]
    for(const {id,kind,reasons} of hits.slice(0,limit)){
        const scheduled=matches&&kind==='card'&&reasons.includes('prospective')
        if(scheduled&&q.diaryCheck) continue
        if(redact(id,q.recallSecrets)!==id) continue
        const r=scheduled?one(db,`select body,kind,coalesce(due_at,event_at) atTime from memory_cards
            where scope=? and id=? and created_at<=? and state='active' and resolution_state='open'
            and kind in ('commitment','event') and (valid_from is null or valid_from<=?)
            and (valid_to is null or valid_to>?)`,c.scope,id,q.asOf,q.asOf,q.asOf):
            kind==='card'?one(db,`select body,kind,coalesce(event_at,created_at) atTime from memory_cards
            where ${cardFilter} and state='active' and id=?`,...c.card,id):
            kind==='message'?one(db,`select body,role,occurred_at atTime from messages where ${valid} and id=?`,...c.msg,id):
            one(db,`select body,kind,coalesce(started_at,created_at) atTime from episodes where ${episodeFilter} and id=?`,...c.ep,id)
        if(!r.body||r.atTime<start||(!scheduled&&r.atTime>end)) continue
        const body=matchCenteredExcerpt(redact(dialogue(r),q.recallSecrets),o.text,600)
        const item={id,kind,subKind:r.kind,occurredAt:stamp(r.atTime),relativeTime:relativeTime(r.atTime,q.asOf),
            excerpt:body,body,expandId:id,evidenceCount:!matches&&kind==='card'?evidence(db,q,c.scope,id).n??0:undefined}
        if(size([...result,item])<=6000) result.push(item)
    }
    return result
}

export function expandMemory(db:YueDatabase,q:Query,o:Expand){
    if(q.diaryCheck||!ownerAccess(db,q)) throw Error('ACCESS_DENIED')
    const {id,radius=6,offset=0}=o,c=context(db,q)
    if(typeof id!=='string'||!id.trim()||!Number.isInteger(radius)||radius<1||radius>15||
        !Number.isSafeInteger(offset)||offset<0) invalid()
    const miss={found:false,messages:[]}
    if(redact(id,q.recallSecrets)!==id) return miss
    const select=`select id,seq,role,body,occurred_at from messages where ${valid}`
    const clean=(s:string)=>redact(s,q.recallSecrets)
    const line=(m:Row)=>({id:clean(m.id),seq:m.seq,role:m.role,at:stamp(m.occurred_at),text:clean(dialogue(m)).slice(0,500)})
    let anchor=one(db,select+' and id=?',...c.msg,id)
    let legacy:Row|undefined
    const source:Row={id,kind:'message'}
    const messages:Row[]=[]
    const result:Row={found:true,source,messages}
    if(!anchor.id){
        const card=one(db,`select body,summary from memory_cards where ${cardFilter} and state in ('active','superseded') and id=?`,...c.card,id)
        if(card.body!==undefined){
            source.kind='card'
            source.summary=clean(card.summary||card.body).slice(0,500)
            anchor=evidence(db,q,c.scope,id)
            if(anchor.id&&anchor.seq==null){
                legacy=anchor
                anchor=one(db,select+' order by abs(occurred_at-?),seq limit 1',...c.msg,legacy.occurred_at)
            }
            if(!anchor.id){
                source.body=clean(card.body)
                source.summary=clean(card.summary??'')
                result.note='本会话没有可定位的原始消息。'
                if(legacy) messages.push(line(legacy))
                // Preserve ordinary cards in full, even when longer than a message snippet.
                while(size(result)>6000&&(source.body||source.summary)){
                    const key=source.body.length>source.summary.length?'body':'summary'
                    source[key]=source[key].slice(0,Math.max(0,source[key].length-(size(result)-6000)))
                }
                return size(result)<=6000?result:miss
            }
        }else{
            const ep=one(db,`select body,kind,coalesce(started_at,created_at) first,ended_at last,created_at
                from episodes where ${episodeFilter} and id=? union all
                select body,'rollup',period_start,period_end,created_at from episode_rollups where ${rollFilter} and id=?`,
                ...c.ep,id,...c.roll,id)
            if(!ep.kind) return miss
            let start=ep.first,end=Math.min(ep.last??ep.created_at,q.asOf)
            // Older compactions stored only the publication time. Their segment retains the exact sequence bounds.
            if(ep.kind==='conversation'&&ep.last==null){
                const range=one(db,`select min(occurred_at) first,max(occurred_at) last from messages where ${valid}
                    and exists(select 1 from segment_episode x join segments s on s.id=x.segment_id
                    where x.episode_id=? and s.scope=? and s.thread_id=? and s.created_at<=?
                    and messages.seq between s.from_seq and s.through_seq)`,...c.msg,id,...c.msg)
                if(range.first!=null){start=range.first;end=range.last}
            }
            Object.assign(source,{kind:ep.kind==='rollup'?'rollup':'episode',summary:clean(ep.body).slice(0,500),
                timeRange:{startAt:stamp(start),endAt:stamp(end)}})
            const count=2*radius+1
            const page=rows(db,select+' and occurred_at between ? and ? order by seq limit ? offset ?',...c.msg,start,end,count+1,offset)
            for(const m of page.slice(0,count)){
                messages.push(line(m))
                if(size(result)>5940){messages.pop();break}
            }
            result.hasMore=messages.length<page.length
            if(result.hasMore) result.nextOffset=offset+messages.length
            return size(result)<=6000&&(!page.length||messages.length)?result:miss
        }
    }
    result.anchorSeq=anchor.seq
    const left=rows(db,select+' and seq<? order by seq desc limit ?',...c.msg,anchor.seq,radius)
    const right=rows(db,select+' and seq>? order by seq limit ?',...c.msg,anchor.seq,radius)
    messages.push(line(anchor))
    if(legacy){
        const exact=line(legacy)
        if(![anchor,...left,...right].some(m=>m.role===exact.role&&clean(dialogue(m)).slice(0,500).split('\n').includes(exact.text))){
            messages.splice(legacy.occurred_at<anchor.occurred_at?0:1,0,exact)
        }
    }
    // Spend the remaining budget nearest to the anchor first.
    for(let i=0;i<radius;i++){
        if(left[i]) messages.unshift(line(left[i]!))
        if(size(result)>6000){messages.shift();break}
        if(right[i]) messages.push(line(right[i]!))
        if(size(result)>6000){messages.pop();break}
    }
    return size(result)<=6000?result:miss
}

export function browseTimeline(db:YueDatabase,q:Query,o:Dates={}){
    if(q.diaryCheck||!ownerAccess(db,q)) throw Error('ACCESS_DENIED')
    const c=context(db,q),{start,end,limit}=bounds(q,o,true)
    const preview=(m:Row)=>redact(dialogue(m),q.recallSecrets).slice(0,140)
    const days:Row[]=[]
    // Use one aggregate per range. Fetch text only for the newest active dates.
    // Split nullable dates into independent index ranges for both counts and daily previews.
    const range=(table:string,fields:string,filter:string,column:string)=>
        `select ${fields},${column} t from ${table} where ${filter} and ${column} between ? and ?
         union all select ${fields},created_at t from ${table} where ${filter} and ${column} is null and created_at between ? and ?`
    const ep=(fields:string)=>range('episodes',fields,episodeFilter+" and kind='conversation'",'started_at')
    const card=(fields:string)=>range('memory_cards',fields,cardFilter+" and state='active'",'event_at')
    const args=(params:typeof c.card,a:number,b:number)=>[...params,a,b,...params,a,b]
    const dates=rows(db,`with activity(isMsg,t) as (
        select 1,occurred_at from messages where ${valid} and occurred_at between ? and ?
        union all ${ep('0')}
        union all select 0,period_start from episode_rollups where ${rollFilter} and period_start between ? and ?
        union all ${card('0')})
        select date(t/1000.0,'unixepoch','+8 hours') date,sum(isMsg) n from activity
        group by 1 order by 1 desc limit ?`,
        ...c.msg,start,end,...args(c.ep,start,end),...c.roll,start,end,...args(c.card,start,end),limit)
    for(const {date,n} of dates){
        const a=shanghai(date),b=Math.min(a+day-1,end)
        const episodes=rows(db,`${ep('id,kind,body')}
            union all select id,'rollup',body,period_start from episode_rollups where ${rollFilter}
            and period_start between ? and ? order by t desc,id limit 2`,...args(c.ep,a,b),...c.roll,a,b)
        const cards=rows(db,`${card('id,kind,body')} order by t desc,id limit 3`,...args(c.card,a,b))
        const first=one(db,`select id from messages where ${valid} and occurred_at between ? and ? order by occurred_at,seq limit 1`,...c.msg,a,b)
        const compact=(r:Row)=>({id:redact(r.id,q.recallSecrets),kind:r.kind,preview:preview(r)})
        const item:Row={date,messageCount:n,firstMessageId:first.id&&redact(first.id,q.recallSecrets),
            sampleExpandId:redact(episodes[0]?.id??first.id??cards[0]?.id,q.recallSecrets),
            episodes:episodes.map(compact),cards:cards.map(compact)}
        if(!episodes.length&&!cards.length){
            const user=one(db,`select body,role from messages where ${valid} and occurred_at between ? and ?
                order by role='user' desc,occurred_at,seq limit 1`,...c.msg,a,b)
            item.preview=preview(user)
        }
        if(size([...days,item])>6000) break
        days.push(item)
    }
    return days
}
