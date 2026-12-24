import {transaction} from '../db/transaction.js'
import {stableId} from '../domain/identity.js'
import {safe} from '../domain/safe-memory.js'
import {rows,type Row,type YueDatabase} from '../domain/types.js'
import type {Match,RecallOptions} from './recall.js'
import {retentionProfile} from './retention.js'
import {evidenceIds} from './evidence.js'

type Entity={name:string;type:'person'|'place'|'topic'|'other'}
const generic=/^(?:旧记忆|新记忆|作息|吃饭|称呼|感情|喜好|约定|身体|吃醋|习惯|计划|安排|状态|我|你|他|她|它|大家|自己|主人|用户|对方|我们|你们|他们|她们|今天|昨天|明天|时间|上班|生活|工作|日常|聊天|闲聊|其他|其它|默认|通用|记忆|偏好|个人|未知|朋友|家人|owner|user|self|assistant|unknown|general|default|other|none|null|yue)$/i
const compounds=/^(?:小[馆时心吃米区事孩学说组型猫狗车雨声路镇店姐]|[天饭]总|老[忘说想怕爱吃睡去问家宅师板公婆人是了年鼠实]|阿姨|走路|马路|公路|大街|小区|公园|车站|爬山|上楼|下楼|回家)$/
const repeatedAction=/^([抱贴亲摸蹭哄拍觉饭我你他她嗯行快早晚乖累困水洗天年常慢看想谢好真哈嘿笑刚渐每总])\1$/
export function extractEntities(body:string,topic='',subjectKey=''){
    const found=new Map<string,Entity>()
    if(!safe(body)||/private[ -]?diary/i.test(body)) return []
    function add(raw:string,type:Entity['type']){
        const name=raw.normalize('NFKC').trim()
        if(repeatedAction.test(name)||/评论区$|找个|个小馆/.test(name)) return
        if(type==='other'&&compounds.test(name)) return
        if(found.size<6&&!found.has(name)&&/^[\p{L}][\p{L}\p{N}·-]{1,11}$/u.test(name)&&
            safe(name)&&!generic.test(name)&&!/^private-?diary$/i.test(name)) found.set(name,{name,type})
    }
    for(const [name] of body.matchAll(/外婆|外公|奶奶|爷爷|妈妈|爸爸|姑妈|姑姑|舅舅|舅妈|叔叔|阿姨|姨妈|表[哥姐弟妹]|堂[哥姐弟妹]|嫂子|姥姥|姥爷|哥哥|姐姐|弟弟|妹妹|岳父|岳母|爸妈|父亲|母亲|姑父|伯父|伯母|婶婶/g)) add(name,'person')
    for(const [name] of body.matchAll(/[小阿老][一-龥]|[一-龥](?:老师|哥|姐|叔|姨|总)/g)){
        if(!compounds.test(name)&&!/^([我的你他她是叫和请有在这那]|老老)/.test(name)) add(name,'person')
    }
    for(const m of body.matchAll(/([一-龥])\1/g)){
        if(/猫|狗|宠物|带上|陪|养|晕车|喂|遛|喜欢|叫|兔|抱|一起|昵称|生病/.test(body)) add(m[0],'person')
    }
    for(const [name] of body.matchAll(/老家|老宅/g)) add(name,'place')
    for(const [raw] of body.matchAll(/[一-龥]{1,3}[山湖河村镇巷街路楼园馆站市区]/g)){
        const name=raw.replace(/^.*[去到住在回从是的过了往和与离]/,'')
        if(!compounds.test(name)&&!/(?:走路|马路|上楼|下楼)$/.test(name)) add(name,'place')
    }
    add(subjectKey,'other')
    if(!compounds.test(topic.trim())) add(topic,'topic')
    return [...found.values()]
}

const active=`select id,scope,body,topic,subject_key,created_at,updated_at,entity_pending from memory_cards
    where state='active' and scope!='private_diary' and scope in (select id from scopes where kind in ('owner','group','public'))`
function writer(db:YueDatabase,asOf:number){
    const entity=db.prepare(`insert into memory_entities(entity_id,scope,canonical_name,entity_type,updated_at)
        values(?,?,?,?,?) on conflict(scope,canonical_name) do update set
            entity_type=case when excluded.entity_type in ('person','place') then excluded.entity_type else entity_type end,
            updated_at=max(updated_at,excluded.updated_at)
        returning entity_id`)
    const link=db.prepare('insert into memory_entity_links(entity_id,card_id,scope,created_at) values(?,?,?,?)')
    const mark=db.prepare('update memory_cards set entity_pending=? where id=?')
    return (c:Row)=>{
        const pending=Number(c.created_at>asOf)
        if(pending!==c.entity_pending) mark.run(pending,c.id)
        if(pending) return
        for(const {name,type} of extractEntities(c.body,c.topic,c.subject_key??'')){
            const id=entity.get(stableId('entity',c.scope,name),c.scope,name,type,c.updated_at)!.entity_id
            link.run(id!,c.id,c.scope,c.created_at)
        }
    }
}
export function syncCardEntities(db:YueDatabase,scope:string,cardId:string,asOf=Date.now()){
    transaction(db,()=>{
        db.prepare('delete from memory_entity_links where scope=? and card_id=?').run(scope,cardId)
        const card=db.prepare(active+' and scope=? and id=?').get(scope,cardId)
        if(card) writer(db,asOf)(card)
    })
}
export function rebuildEntityGraph(db:YueDatabase,asOf=Date.now()){
    transaction(db,()=>{
        db.exec('delete from memory_entity_links; delete from memory_entities')
        rows(db,active).forEach(writer(db,asOf))
    })
}

export function entityNeighbors(db:YueDatabase,scope:string,threadId:string,now:number,text:string,selected:Match[],
    options:RecallOptions,explicit:boolean,slots:number,skip:Set<string>){
    const seeds=selected.filter(m=>m.kind==='card'&&m.matchSource==='body'&&m.evidence>=.65).slice(0,2)
    const out:Match[]=[]
    if(!seeds.length||scope==='private_diary'||slots<=0||!safe(text)) return out
    // Future-dated imports stay outside the graph until the local query clock reaches them.
    const due=active+' and entity_pending=1 and scope=? and created_at<=?'
    if(db.prepare(due+' limit 1').get(scope,now))
        transaction(db,()=>rows(db,due,scope,now).forEach(writer(db,now)))
    const seen=new Set([...skip,...selected.map(m=>m.id)])
    const passive=!explicit&&!options.manual
    let remainingFacts=options.factCap??Infinity
    for(const seed of seeds){
        const bridges=rows(db,`select e.entity_id,canonical_name name from memory_entity_links l
            join memory_entities e on e.entity_id=l.entity_id and e.scope=l.scope
            where e.entity_type in ('person','place') and l.scope=? and card_id=? and l.created_at<=? order by canonical_name`,scope,seed.id,now)
        const indirect=bridges.filter(b=>!text.includes(b.name.toLowerCase()))
        for(const b of indirect.length?indirect:bridges){
            if(!safe(b.name)||options.recallSecrets?.some(s=>s&&b.name.includes(s))) continue
            // Stop at the 26th edge before touching card bodies, including expired hubs.
            if(db.prepare(`select 1 from memory_entity_links where scope=? and entity_id=?
                and created_at<=? limit 1 offset 25`).get(scope,b.entity_id,now)) continue
            const neighbors=rows(db,`select c.id,c.kind,c.created_at,c.valid_from,c.valid_to,c.event_at,c.importance,c.pinned,
                c.importance_tier,c.stability_days,c.last_reinforced_at,c.last_mention_at,c.updated_at from memory_entity_links l join memory_cards c
                on c.id=l.card_id and c.scope=l.scope where l.scope=? and entity_id=? and l.created_at<=?
                and c.created_at<=? and state='active' and (valid_from is null or valid_from<=?)
                and (valid_to is null or valid_to>?) and (kind not in ('event','commitment') or resolution_state='open')`,scope,b.entity_id,now,now,now,now)
            if(!neighbors.some(c=>c.id===seed.id)) continue
            for(const c of neighbors.sort((a,b)=>b.importance-a.importance||b.created_at-a.created_at||a.id.localeCompare(b.id))){
                if(seen.has(c.id)||c.id===options.currentId||options.visibleCardIds?.has(c.id)||
                    passive&&(options.recentlyInjectedIds?.has(c.id)||retentionProfile(c,now,options).cold)) continue
                if(c.kind==='fact'||c.kind==='preference'){
                    if(remainingFacts<=0) continue
                    remainingFacts--
                }
                const score=seed.rank*(.7-.1*out.length)
                out.push({id:c.id,kind:'card',score,rank:score,evidence:seed.evidence*.7,
                    time:c.event_at??c.valid_from??c.created_at,validFrom:c.valid_from??c.created_at,validTo:c.valid_to,
                    historical:false,reasons:['entity'],matchSource:'entity',via:'entity:'+b.name,terms:[b.name],
                    evidenceIds:[c.id,...evidenceIds(db,c.id,scope,threadId)]})
                seen.add(c.id)
                if(out.length>=Math.min(2,slots)) return out
            }
        }
    }
    return out
}
