import {randomUUID} from 'node:crypto'
import {safe} from '../domain/safe-memory.js'
export {safe}
import {sanitizeTriggers} from '../memory/triggers.js'
import {episodic,polarityConflict} from '../memory/polarity.js'
import {one,rows,type Row,type YueDatabase} from '../domain/types.js'
import {day,shanghai} from '../domain/time.js'
import {transaction} from '../db/transaction.js'
import {reinforceCard} from '../memory/retention.js'
import {parseDueAt,defaultRemindWindow} from '../memory/prospective.js'
import {insertCard} from '../memory/repository.js'
import {bindEvidence} from '../memory/evidence.js'
import {supersedeCard} from '../memory/temporal.js'
import {refreshCardDocument} from '../memory/search-projection.js'
import {normalizedBody} from '../memory/tokenize.js'

export const dateOf=(at:number)=>new Date(at+28800000).toISOString().slice(0,10)
export function normalizeTime(text:string,at:number){
    const monday=at-((new Date(at+28800000).getUTCDay()+6)%7)*day
    return text.replace(/大后天|今天|昨天|明天|前天|后天|[上下本]周[一二三四五六日天]?/g,w=>{
        if(w[1]!=='周') return dateOf(at+(['前天','昨天','今天','明天','后天','大后天'].indexOf(w)-2)*day)
        const start=monday+('上本下'.indexOf(w[0]!)-1)*7*day
        return w[2]?dateOf(start+'一二三四五六日'.indexOf(w[2].replace('天','日'))*day):dateOf(start)+'至'+dateOf(start+6*day)
    })
}
export const factPrompt='facts 为数组，每条含 speaker(user/assistant)、body(逐字摘录同一说话人的完整陈述)、sourceMessageIds(原文 id 数组)、kind(fact/event/preference/commitment/feeling)、topic、subject_key、predicate_key、confidence(0到1)，可选 salience(milestone/high_warmth/care/routine)，可选 triggers(最多12个2至16字的具体联想词，只依据原话，不引用工具输出)。不把还没洗澡、刚吃完等短暂状态当作长期 fact，不得提取当前时间、今天星期几、过了零点是周几等瞬时日历断言；助手单方口误不得作为持久事实。body 要保留主语和具体对象，避免只摘“我已经订好了”。不得提取凭据或修改人格。'
function outsideOnly(f:Row,source:Row[],outside:string[]){
    if(!outside.length) return false
    const speech=source.filter(m=>m.role===f.speaker&&f.sourceMessageIds.includes(m.id)).map(m=>m.body)
    for(const cue of sanitizeTriggers(f.triggers)){
        if(outside.some(s=>normalizedBody(s).includes(cue))&&!speech.some(s=>normalizedBody(s).includes(cue))) return true
    }
    for(const text of [...sanitizeTriggers(f.triggers),f.body,f.topic,f.subject_key,f.predicate_key]){
        if(typeof text!=='string'||speech.some(s=>s.includes(text))) continue
        for(const run of text.match(/[\p{L}\p{N}]+/gu)??[]){
            // A longer tool span can be absent even if each four-character window occurs separately.
            for(let i=0;i<=run.length-4;i++){
                let end=i+4
                while(end<=run.length&&speech.some(s=>s.includes(run.slice(i,end)))) end++
                if(end<=run.length&&outside.some(s=>s.includes(run.slice(i,end)))) return true
                if(end>run.length) break
            }
        }
    }
    return false
}
export function grounded(f:Row,source:Row[],outside:string[]=[]){
    return !!f && ['user','assistant'].includes(f.speaker) && safe(f.body) &&
        Array.isArray(f.sourceMessageIds)&&f.sourceMessageIds.length>0 &&
        f.sourceMessageIds.every((id:unknown)=>source.some(m=>typeof id==='string' && m.id===id && m.role===f.speaker &&
            safe(m.body) && [m.body,...m.body.split(/[。！？；\n]/)].some(line=>line.trim()===f.body.trim()))) &&
        (f.triggers===undefined||Array.isArray(f.triggers)&&f.triggers.every((x:unknown)=>safe(x)&&sanitizeTriggers([x]).length)) &&
        !outsideOnly(f,source,outside) &&
        !(f.subject_key==='user'&&f.speaker!=='user'||f.subject_key==='assistant'&&f.speaker!=='assistant')
}
const calendarMeta=/^(?:当前日期|当前时间|今天日期|今天星期|当前星期|星期几|日期时间)$/
const weekdayClaim=/(?:今天|现在|如今|刚?过了零点|已经)[^。！？\n]{0,8}?(?:就是|是|已经(?:是)?|变(?:成)?)(?:周|星期|礼拜)([一二三四五六日天])/
const bareClock=/^(?:[哦啊嗯对呀哎嘛，,\s]*)(?:(?:刚?过了零点|现在|今天|如今)(?:就|已经|也)?是?(?:(?:周|星期|礼拜)[一二三四五六日天]|\d{1,2}点\d{0,2}分?)|(?:周|星期|礼拜)[一二三四五六日天])[了啦呀啊哦吧。！!~～\s]*$/

export function isEphemeralOrFalseCalendar(f:Row,body:string,occurredAt:number){
    const meta=[f.subject_key,f.topic,f.predicate_key].some(v=>typeof v==='string'&&calendarMeta.test(v.trim()))
    const claim=weekdayClaim.exec(String(f.body??''))??weekdayClaim.exec(body)
    if(claim){
        const actual='日一二三四五六'[new Date(occurredAt+28800000).getUTCDay()]
        const claimed=claim[1]==='天'?'日':claim[1]
        if(claimed!==actual) return true
    }
    const kind=f.kind??'fact'
    if(meta&&(kind==='fact'||bareClock.test(String(f.body??'').trim())||!!claim)) return true
    if(kind==='fact'&&(bareClock.test(String(f.body??'').trim())||(f.speaker==='assistant'&&!!claim))) return true
    return false
}
function eventTime(body:string,value:unknown,occurredAt?:number){
    const date=body.match(/(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})日?/)
    try{
        if(date){
            const ymd=date[1]+'-'+date[2]!.padStart(2,'0')+'-'+date[3]!.padStart(2,'0')
            if(occurredAt!=null&&ymd===dateOf(occurredAt)&&!/\d{1,2}[:：点时]/.test(body)) return occurredAt
            return shanghai(ymd)
        }
        if(typeof value==='string') return shanghai(value)
        if(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<8640000000000000) return value
    }catch{ /* Ignore malformed dates. */ }
}
export function saveFacts(db:YueDatabase,scope:string,at:number,source:Row[],facts:Row[],outside:string[]=[],pin=false){
    return transaction(db,()=>{
        const ids:string[]=[]
        for(const f of facts){
            if(!grounded(f,source,outside)||!safe(JSON.stringify(f))||!['fact','preference','event','commitment','feeling'].includes(f.kind??'fact')) continue
            const m=source.find(x=>x.id===f.sourceMessageIds[0])!
            const body=normalizeTime(f.body,m.occurred_at)
            if(isEphemeralOrFalseCalendar(f,body,m.occurred_at)) continue
            const subject=typeof f.subject_key==='string'?f.subject_key.trim():''
            const predicate=typeof f.predicate_key==='string'?f.predicate_key.trim():''
            const confidence=typeof f.confidence==='number'&&f.confidence>=0&&f.confidence<=1?f.confidence:0.5
            const messageIds=[...new Set<string>(f.sourceMessageIds)]
            const scheduled=f.kind==='commitment'||f.kind==='event'
            const parsedDue=scheduled?parseDueAt(f.body,m.occurred_at):undefined
            const explicitClock=/\d{1,2}[:：点时]|凌晨|早上|上午|中午|下午|傍晚|晚上|夜里|下班|午休/.test(f.body)
            const eventAt=(parsedDue!=null&&(explicitClock||parsedDue>m.occurred_at)?parsedDue:undefined)??eventTime(body,f.event_at,m.occurred_at)
            const same=one(db,`select c.id,c.kind,c.event_at,c.triggers_json from memory_cards c left join search_docs d
                on d.scope=c.scope and d.kind='card' and d.target_id=c.id
                where c.scope=? and c.state='active' and (c.body=? or coalesce(d.normalized,normalized_body(c.body))=?)
                order by c.created_at desc limit 1`,scope,body,normalizedBody(body))
            if(same.id){
                if(same.kind==='persona') continue
                if(same.event_at==null&&eventAt!=null){
                    db.prepare('update memory_cards set event_at=? where id=?').run(eventAt,same.id)
                    if(eventAt>at&&['commitment','event'].includes(same.kind)){
                        const win=defaultRemindWindow(eventAt,at,body)
                        db.prepare('update memory_cards set due_at=?,remind_window_start=?,remind_window_end=? where id=? and due_at is null')
                            .run(eventAt,win.remindWindowStart,win.remindWindowEnd,same.id)
                    }
                }
                let mentions=0
                for(const id of messageIds){
                    if(one(db,'select id from card_evidence where card_id=? and (message_id=? or legacy_ref=?)',same.id,id,id).id) continue
                    bindEvidence(db,same.id,id)
                    mentions++
                }
                if(mentions && f.speaker==='user') reinforceCard(db,{scope,cardId:same.id,at,reason:'user_remention'})
                const merged=JSON.stringify(sanitizeTriggers([...JSON.parse(same.triggers_json),...sanitizeTriggers(f.triggers)]))
                if(merged!==same.triggers_json) db.prepare('update memory_cards set triggers_json=? where id=?').run(merged,same.id)
                if(pin) db.prepare("update memory_cards set pinned=1,importance_tier='core',ttl_kind='permanent',updated_at=? where id=?").run(at,same.id)
                if(pin||mentions||merged!==same.triggers_json){
                    db.prepare(`update memory_cards set mention_count=mention_count+?,last_mention_at=?,
                        updated_at=max(updated_at,?),confidence=max(confidence,?) where id=?`).run(mentions,at,at,confidence,same.id)
                    refreshCardDocument(db,scope,same.id)
                    ids.push(same.id)
                }
                continue
            }
            const persistent=f.kind!=='event'&&!episodic(body)
            let old=persistent&&subject&&predicate?rows(db,`select * from memory_cards where scope=? and subject_key=? and predicate_key=?
                and state='active' and kind!='event' and (valid_to is null or valid_to>?) order by created_at desc`,scope,subject,predicate,at)
                .find(c=>!episodic(c.body))??{}:{}
            const keyed=!!old.id
            if(persistent&&!old.id) old=rows(db,`select c.* from memory_cards c where scope=? and state='active' and kind not in ('persona','event')
                and (valid_to is null or valid_to>?) and not exists(select 1 from card_evidence e join messages m on m.id=e.message_id
                where e.card_id=c.id and m.role<>?) order by valid_from desc`,scope,at,m.role).find(c=>polarityConflict(c.body,body))??{}
            if(old.id){
                const last=one(db,'select max(m.occurred_at) t from card_evidence e join messages m on m.id=e.message_id where e.card_id=?',old.id)
                if(m.occurred_at<(last.t??old.valid_from??0)) continue
            }
            if(old.kind==='persona'||old.body===body||one(db,`select c.id from memory_cards c join card_evidence e on e.card_id=c.id
                where c.scope=? and c.body=? and (e.message_id=? or e.legacy_ref=?)`,scope,body,m.id,m.id).id) continue
            const card={pinned:pin,salience:f.salience,ttlKind:f.ttlKind,subjectKey:subject,triggers:sanitizeTriggers(f.triggers),validFrom:m.occurred_at,eventAt,id:randomUUID(),scope,createdAt:at,kind:f.kind??'fact',body,topic:typeof f.topic==='string'?f.topic:''}
            const effectiveAt=m.occurred_at>(old.valid_from??-Infinity)?m.occurred_at:at
            const replace=keyed && confidence>=.85 && effectiveAt>(old.valid_from??-Infinity) && m.occurred_at<=at
            if(replace){
                supersedeCard(db,{oldId:old.id,newCard:card,at,effectiveAt,messageIds})
            }
            else {
                insertCard(db,card)
                for(const id of messageIds) bindEvidence(db,card.id,id)
            }
            db.prepare('update memory_cards set subject_key=?,predicate_key=?,confidence=?,state=? where id=?')
                .run(subject||null,predicate||null,confidence,old.id&&!replace?'disputed':'active',card.id)
            if(old.id&&!replace) db.prepare('insert into card_conflicts values(?,?)').run(card.id,old.id)
            if(!replace) refreshCardDocument(db,scope,card.id)
            ids.push(card.id)
        }
        return ids
    })
}
