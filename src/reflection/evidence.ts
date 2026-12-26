import {safe} from '../domain/safe-memory.js'
import {shanghai} from '../domain/time.js'
import {dateOf} from '../compression/guard.js'
import {batchRows} from '../context/wake.js'
import {messageIdentity} from '../adapters/snowluma/live.js'
import {rows,type Row,type YueDatabase} from '../domain/types.js'
import {redact} from '../domain/sensitive.js'
import {clip} from '../domain/safe-text.js'

// Only an actual utterance is evidence. Do not carry attachment labels,
// forwarded payloads, model tool arguments, or the private final into cards.
export function directSpeech(body:string){
    let text=body
    try{
        const data=JSON.parse(body)
        if(Array.isArray(data)) text=data.map(m=>typeof m?.text==='string'?m.text:'').join('\n')
    }catch{/* an older transcript may be plain text */}
    return redact(text.replace(/\[(?:CQ:[^\]]*|(?:QQ )?(?:图片|表情包?|动画表情|转发消息|合并转发|文件|视频|语音|卡片消息|戳一戳)[^\]]*)\]/gi,' ')).trim()
}
export function speechOnly(db:YueDatabase,threadId:string,source:Row[],includeUnattributed=false):Row[]{
    return source.flatMap(m=>{
        // Legacy archive rows are channel='qq' too, but have no Yue turn.
        // Preserve unknown speakers as unknown for handoff, never for facts.
        const archive=m.turn_id==null
        if(!['user','assistant'].includes(m.role)&&!(includeUnattributed&&archive&&m.role==='unknown')) return []
        const meta=JSON.parse(m.metadata_json??'{}')
        if(meta.failed||meta.tool_calls) return []
        let body=m.body as string
        if(m.role==='assistant'&&!archive){
            body=rows(db,"select json_extract(payload_json,'$.text') text from deliveries where scope='owner' and thread_id=? and turn_id=? and channel='qq' and state='confirmed' and action='message' order by part_no",threadId,m.turn_id)
                .map(d=>d.text).join('\n')
        }
        body=directSpeech(body)
        return body?[{id:m.id,role:m.role,body,occurred_at:m.occurred_at}]:[]
    })
}
export function ownerConversation(db:YueDatabase,id:string,from:number,until:number,eligible:(m:Row)=>boolean=()=>true){
    const buckets:Row[][]=[]
    for(let end=until;end>=from&&buckets.length<7;){
        const start=shanghai(dateOf(end))
        const bucket=readDay(db,id,Math.max(start,from),end,eligible)
        if(bucket.length) buckets.push(bucket)
        end=start-1
    }
    const selected:Row[]=[]
    let left=48000
    function take(bucket:Row[],limit:number,budget:number){
        while(bucket.length&&limit>0&&budget>0){
            const m=bucket[0]!
            if(m.body.length>budget) break
            selected.push(bucket.shift()!)
            budget-=m.body.length
            left-=m.body.length
            limit--
        }
    }
    for(const b of buckets) take(b,Math.floor(600/buckets.length),Math.floor(48000/buckets.length))
    for(const b of buckets) take(b,600-selected.length,left)
    return selected.sort((a,b)=>b.occurred_at-a.occurred_at).reverse()
}
function readDay(db:YueDatabase,id:string,from:number,until:number,eligible:(m:Row)=>boolean){
    const source=rows(db,`SELECT id,turn_id,role,body,occurred_at FROM messages WHERE scope='owner'
        AND (thread_id=? OR thread_id=(SELECT archive FROM qq_predecessors WHERE live=?))
        AND (role='user' OR turn_id IS NULL AND thread_id<>?) AND occurred_at BETWEEN ? AND ? AND role IN ('user','assistant') AND json_type(metadata_json,'$.tool_calls') IS NULL
        AND coalesce(json_extract(metadata_json,'$.failed'),0)=0 ORDER BY occurred_at DESC,seq DESC LIMIT 600`,id,id,id,from,until)
    // Keep pre-upgrade transcripts, but never count a replayed batch twice.
    const exists=db.prepare('select 1 from qq_incoming where thread_id=? and identity=?')
    const records=speechOnly(db,id,source.map(m=>{
        const batch=m.role==='user'?batchRows(m.body):[]
        return batch.length?{...m,body:JSON.stringify(batch.filter(b=>!exists.get(id,messageIdentity(b))))}:m
    }))
    const speech=rows(db,`with receipts as (
        select delivery_id,payload_json,coalesce(case when json_type(payload_json,'$.throughSeq') is null then (select occurred_at from messages m where m.thread_id=d.thread_id
            and m.turn_id=d.turn_id and m.scope='owner' and m.role='assistant' order by seq desc limit 1) end,confirmed_at,updated_at) at_time
        from deliveries d where thread_id=? and scope='owner' and channel='qq' and state='confirmed' and action='message')
        select 'in:'||json_array(thread_id,identity) id,'user' role,body,occurred_at
        from qq_incoming where thread_id=? and occurred_at between ? and ?
        union all select 'out:'||delivery_id,'assistant',json_extract(payload_json,'$.text'),at_time
        from receipts where at_time between ? and ? order by occurred_at desc limit 600`,id,id,from,until,from,until)
    for(const m of speech){
        const body=directSpeech(m.body??'')
        if(body) records.push({...m,body})
    }
    records.sort((a,b)=>b.occurred_at-a.occurred_at||Number(b.role==='assistant')-Number(a.role==='assistant'))
    let left=48000
    const selected:Row[]=[]
    for(const m of records){
        if(left<=0) break
        if(!eligible(m)) continue
        const body=clip(m.body,Math.min(1000,left))
        left-=body.length
        selected.push({id:m.id,role:m.role,body,occurred_at:m.occurred_at})
    }
    return selected
}

export function speechLines(m:Row,strict=false):Row[]{
    let parts:Row[]=[{text:m.body}]
    try{
        const parsed=JSON.parse(m.body)
        if(Array.isArray(parsed)) parts=parsed
        else if(parsed&&typeof parsed==='object') return []
    }catch{/* Plain QQ text. */}
    if(strict&&parts.some(p=>!p||p.forwardIds?.length||p.attachments?.length||p.media?.length||p.replyQuote||
        p.attachment||p.forward||p.forwarded||p.forwardId||p.tool_calls||p.private||p.type==='tool'||
        ['assistant','system','tool','other'].includes(p.speaker))) return []
    return parts.flatMap(p=>{
        if(typeof p?.text!=='string'||p.forward||p.forwarded||p.forwardId||p.tool_calls||p.private||
            (p.role&&p.role!=='user')||(p.type&&!['text','message'].includes(p.type))) return []
        if(/(?:\[|【)?(?:合并转发|转发消息|转发记录|转发内容|工具返回|工具结果|工具输出|私密日记)|^(?:转发|tool|system|工具)[:：]|\[(?:转发|工具|附件|表情|QQ表情|face|emoji)/i.test(p.text.trim())) return []
        if(strict&&(!safe(p.text)||directSpeech(p.text)!==p.text.trim()||/[\r\n]/.test(p.text.trim()))) return []
        return directSpeech(p.text).split('\n').filter(s=>safe(s)&&/[\p{L}\p{N}]/u.test(s)).map(body=>({...m,body}))
    })
}
