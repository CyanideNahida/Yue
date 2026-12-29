import {one,rows,type YueDatabase} from '../domain/types.js'
import {redact} from '../domain/sensitive.js'
import {plain} from '../domain/safe-text.js'
import {directSpeech} from '../reflection/evidence.js'
import {batchRows} from './wake.js'

type Input={scope:string;threadId:string;asOf:number;recallSecrets?:readonly string[]|undefined;
    currentId?:string|undefined;excludeMsgIds?:readonly string[]|undefined}
type Line={at:number;role:string;text:string}
function allowed(id:string,channel:string){
    return channel==='desktop'?id==='desktop'||id==='desktop:main':channel==='qq'&&/^qq:private:\d+$/.test(id)
}

function dialogue(db:YueDatabase,{scope,threadId,asOf,recallSecrets,currentId,excludeMsgIds}:Input,id:string,from:number){
    const qq=id.startsWith('qq:')
    // The triggering message and its receipts are already on disk when the context is built.
    const excluded=new Set(id===threadId?excludeMsgIds?.flatMap(key=>[key,'msg:'+key]):[])
    const lines:Line[]=[]
    function add(at:number,role:string,body:unknown){
        if(typeof body!=='string'||at<from||at>asOf) return
        const text=plain(redact(directSpeech(body),recallSecrets),72)
        if(text) lines.push({at,role,text})
    }
    if(qq){
        for(const m of rows(db,`select identity,body,occurred_at from qq_incoming
            where thread_id=? and occurred_at between ? and ? order by occurred_at,rowid`,id,from,asOf))
            if(!excluded.has(m.identity)) add(m.occurred_at,'user',m.body)
        for(const d of rows(db,`select json_extract(payload_json,'$.text') body,coalesce(confirmed_at,updated_at) at_time
            from deliveries where scope=? and thread_id=? and channel='qq' and state='confirmed'
            and action='message' and coalesce(confirmed_at,updated_at) between ? and ? order by at_time,rowid`,scope,id,from,asOf))
            add(d.at_time,'assistant',d.body)
    }
    // Live QQ batches can replay inbound messages on later wakes. Prefer the original receipt.
    const seen=db.prepare('select 1 from qq_incoming where thread_id=? and identity=?')
    for(const m of rows(db,`select id,role,body,occurred_at from messages
        where scope=? and thread_id=? and channel=? and occurred_at between ? and ?
        and (role='user' or (channel='desktop' and role='assistant'))
        and coalesce(json_extract(metadata_json,'$.failed'),0)=0
        and json_type(metadata_json,'$.tool_calls') is null order by occurred_at,seq`,
        scope,id,qq?'qq':'desktop',from,asOf)){
        if(id===threadId&&m.id===currentId) continue
        if(!qq){add(m.occurred_at,m.role,m.body);continue}
        const batch=batchRows(m.body)
        if(!batch.length&&!/^\s*[[{]/.test(m.body)) add(m.occurred_at,'user',m.body)
        for(const item of batch){
            if(item.private||item.forwarded||item.tool_calls||['assistant','system','tool','other'].includes(item.speaker)||
                excluded.has('msg:'+item.msgId)||seen.get(id,'msg:'+item.msgId)) continue
            add(Number.isSafeInteger(item.receivedAt)?item.receivedAt:m.occurred_at,'user',item.text)
        }
    }
    return lines.sort((a,b)=>a.at-b.at).slice(-2)
}

export function crossThreadPulse(db:YueDatabase,input:Input):string[]{
    const {scope,threadId,asOf}=input
    if(scope==='private_diary'||!allowed(threadId,one(db,`select t.channel from threads t join scopes s on t.scope=s.id
        where t.scope=? and t.id=? and s.kind='owner'`,scope,threadId).channel)) return []
    // Older interactions cannot outrank any sibling in the 24-hour window.
    const from=asOf-24*3600_000
    const currentLast=dialogue(db,input,threadId,from).at(-1)?.at??-Infinity
    if(currentLast>=asOf) return []
    let latest:Line[]=[],label=''
    for(const t of rows(db,`select id,channel from threads where scope=? and id<>?
        and channel in ('desktop','qq') order by id`,scope,threadId)){
        if(!allowed(t.id,t.channel)) continue
        const lines=dialogue(db,input,t.id,Math.max(from,currentLast+1))
        if(lines.length&&lines.at(-1)!.at>(latest.at(-1)?.at??-Infinity)){
            latest=lines
            label=t.channel==='qq'?'QQ私聊':'桌面'
        }
    }
    return latest.map(({at,role,text})=>{
        const stamp=new Date(at+28800000).toISOString().slice(5,16).replace('T',' ')
        return plain('['+stamp+' '+label+'] '+(role==='user'?'主人':'玥')+': '+text,72)
    })
}
