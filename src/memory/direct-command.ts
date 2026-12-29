import {randomUUID} from 'node:crypto'
import {normalizeTime,safe} from '../compression/guard.js'
import {transaction} from '../db/transaction.js'
import {one,rows,type YueDatabase} from '../domain/types.js'
import {speechLines} from '../reflection/evidence.js'
import {syncCardEntities} from './entities.js'
import {bindEvidence} from './evidence.js'
import {insertCard} from './repository.js'
import {refreshCardDocument,removeSearchDocument} from './search-projection.js'
import {normalizedBody,tokenize} from './tokenize.js'

type Input={scope:string;threadId:string;asOf:number;userMessages:{id:string;body:string;occurredAt:number}[]}
const remember=/^(?:请|帮我|给我|你|玥)?(?:一定要?|好好)?(?:记住|记一下|记好)[：:，,\s]+(.{3,160})$/u
const forget=/^(?:请|帮我|你|玥)?(?:把|关于)?(.{2,60}?)(?:这事|这件事|那件事|的记忆|相关的事|的事)?(?:忘掉|忘了吧|忘记吧|删掉记忆|别再记了|以后别提了)[吧呀啊啦。！!~～]*$/u
const forgetFirst=/^(?:请|帮我)?(?:忘掉|删掉记忆)[：:，,\s]+(.{2,60})$/u

function topicMatcher(raw:string){
    const target=normalizedBody(raw).replace(/[。！!~～]+$/,'').replace(/(?:相关的事|的记忆|的事)$/,'')
        .replace(/^我(?:的)?(?=.{2})/u,'').trim()
    if(/^(?:算了|帮我|请你|给我|这个|那个|这些|那些|这件事|那件事|这事|那事|所有|全部|一切|记忆|事情|相关的事|刚才|刚刚|之前)$/.test(target)) return
    const tokens=tokenize(target).words.filter(t=>!/^(?:我|的|你|把|请|关于|事|了|吧|这|那|件|相关|事情|记忆)$/.test(t))
    const exact=/\p{Script=Han}{2}/u.test(target)
    if(!tokens.length||(!exact&&tokens.length<2)) return
    return (text:string)=>{
        const body=normalizedBody(text)
        return (exact&&body.includes(target))||(tokens.length>=2&&tokens.every(t=>body.includes(t)))
    }
}

export function applyDirectMemoryCommand(db:YueDatabase,{scope,threadId,asOf,userMessages}:Input){
    if(scope==='private_diary') return
    const thread=one(db,`select t.channel from threads t join scopes s on s.id=t.scope
        where t.id=? and t.scope=? and s.kind='owner'`,threadId,scope)
    if(thread.channel!=='desktop'&&!(thread.channel==='qq'&&/^qq:private:\d+$/.test(threadId))) return
    for(const m of userMessages){
        if(m.occurredAt>asOf||!safe(m.body)||!/(记住|记一下|记好|忘|删掉记忆|别再记|别提)/.test(m.body)) continue
        if(thread.channel==='desktop'&&/^\s*\[/.test(m.body)) continue
        const incoming=m.id.startsWith('in:')
        if(incoming){
            if(scope!=='owner'||thread.channel!=='qq'||/^\s*\[/.test(m.body)) continue
            let ref
            try{ref=JSON.parse(m.id.slice(3))}catch{continue}
            if(!Array.isArray(ref)||typeof ref[1]!=='string'||m.id!=='in:'+JSON.stringify([threadId,ref[1]])) continue
            if(!one(db,`select 1 ok from qq_incoming where thread_id=? and identity=? and body=? and occurred_at=?`,
                threadId,ref[1],m.body,m.occurredAt).ok) continue
        }else if(!one(db,`select id from messages where id=? and scope=? and thread_id=? and role='user'
            and body=? and occurred_at=? and json_array_length(media_json)=0
            and coalesce(json_extract(metadata_json,'$.failed'),0)=0
            and json_type(metadata_json,'$.tool_calls') is null
            and not exists(select 1 from json_each(metadata_json)
                where key in ('diaryCheck','forwarded','forward','attachments','replyQuote','private')
                and type not in ('false','null') and value not in (0,'','[]'))`,
            m.id,scope,threadId,m.body,m.occurredAt).id) continue
        for(const {body} of speechLines(m,true)){
            if(/[?？吗没呢]|记不记得/.test(body)) continue
            const statement=remember.exec(body)?.[1]?.trim()
            if(statement){
                const text=normalizeTime(statement,m.occurredAt)
                if(Array.from(statement).length<3||!safe(text)) continue
                transaction(db,()=>{
                    const previous=one(db,`select id from memory_cards where scope=? and state='active' and kind!='persona'
                        and normalized_body(body)=? order by pinned desc,created_at desc,id limit 1`,scope,normalizedBody(text))
                    const id=previous.id??randomUUID()
                    if(!previous.id) insertCard(db,{id,scope,kind:'fact',body:text,createdAt:asOf,validFrom:m.occurredAt,pinned:true})
                    if(!one(db,`select id from card_evidence where card_id=? and ${incoming?'legacy_ref':'message_id'}=?`,id,m.id).id){
                        bindEvidence(db,id,m.id)
                        db.prepare('update memory_cards set mention_count=mention_count+1,last_mention_at=? where id=?').run(m.occurredAt,id)
                    }
                    db.prepare(`update memory_cards set pinned=1,importance_tier='core',ttl_kind='permanent',
                        confidence=0.95,updated_at=? where id=?`).run(asOf,id)
                    refreshCardDocument(db,scope,id,asOf)
                })
                continue
            }
            if(/不要|别把|别忘|不能|不想|不许|不准|记住|记一下|记好/.test(body)) continue
            const raw=forgetFirst.exec(body)?.[1]??forget.exec(body)?.[1]
            const matches=raw&&topicMatcher(raw)
            if(!matches) continue
            transaction(db,()=>{
                for(const c of rows(db,`select id,body,topic,triggers_json from memory_cards
                    where scope=? and state in ('active','disputed') and kind!='persona'`,scope)){
                    if(!matches([c.body,c.topic,...JSON.parse(c.triggers_json)].join(' '))) continue
                    db.prepare("update memory_cards set state='retired',updated_at=? where id=?").run(asOf,c.id)
                    removeSearchDocument(db,scope,'card',c.id)
                    syncCardEntities(db,scope,c.id,asOf)
                }
            })
        }
    }
}
