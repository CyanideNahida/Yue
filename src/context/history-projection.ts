import {clip} from '../domain/safe-text.js'
import type {Row} from '../domain/types.js'
import type {Message,ToolCall} from '../gateway/providers.js'
import {conversation} from './wake.js'

const lookups=new Set(['memory_search','memory_expand','memory_timeline','diary_read','qq_get_prompt'])
const reads=new Set(['qq_wait_for_messages','qq_get_unread_messages','qq_get_recent_messages'])

function excerpts(data:Row){
    const items:unknown[]=Array.isArray(data)?data:
        [data.messages,data.items,data.lines,data.results,data.entries].find(Array.isArray)??[data]
    const excerpts:string[]=[]
    for(const item of items.slice(0,2)){
        const row=item as Row
        const text=typeof item==='string'?item:row?.text??row?.body??row?.summary??row?.excerpt??row?.content
        if(typeof text!=='string') continue
        // Escapes count against the serialized limit too.
        let length=100
        while(length){
            const part=clip(text,length)
            if(JSON.stringify({count:items.length,excerpts:[...excerpts,part]}).length<=280){
                excerpts.push(part)
                break
            }
            length=Math.floor(length/2)
        }
    }
    return JSON.stringify({count:items.length,excerpts})
}

function leanMessages(items:Row[],owner:boolean){
    return items.map(item=>{
        const {seq,msgId,speaker,text}=item
        const lean:Row={seq,msgId,speaker:owner?'主人':speaker,text}
        for(const key of ['reply','replyQuote','at','poke','media','attachments','forwardIds']){
            const value=item[key]
            if(value&&(typeof value!=='object'||Object.keys(value).length)) lean[key]=value
        }
        return lean
    })
}

function projectResult(name:string,body:string,owner:boolean){
    const send=name==='qq_send_message'||name==='qq_reply'
    if(!send&&!reads.has(name)&&name!=='qq_list_stickers'&&!(lookups.has(name)&&body.length>400)) return body
    let data:Row
    try{data=JSON.parse(body)}catch{return body}
    if(!data||typeof data!=='object'||data.notice||data.security||data.untrusted) return body
    const {readThroughSeq,reason}=data
    const coalesced=send&&data.coalesced===true&&Array.isArray(data.newMessages)
    if(!coalesced&&(data.ok===false||data.error||reason==='STICKER_PAGE_LIMIT')) return body
    if(lookups.has(name)) return excerpts(data)
    if(name==='qq_list_stickers'&&Array.isArray(data.items))
        return JSON.stringify({total:data.total,returned:data.items.length})
    const items=coalesced?data.newMessages:Array.isArray(data)?data:data.messages
    if(!Array.isArray(items)||!items.every(m=>m&&typeof m==='object'&&!Array.isArray(m))) return body
    if(coalesced) return JSON.stringify({ok:false,coalesced:true,reason,newMessages:leanMessages(items,owner),readThroughSeq})
    if(!reads.has(name)) return body
    const messages=leanMessages(items,owner)
    return JSON.stringify({messages,readThroughSeq,...(data.partial?{partial:true}:{}),
        ...(data.timedOut&&!messages.length?{timedOut:true}:{})})
}

// One replay message per L2 row. Never use the clock, budget or turn position here.
export function projectCompletedTurn(turn:Row[],{desktop,owner}:{desktop:boolean;owner:boolean}):Message[]{
    const calls=new Map<string,ToolCall['function']>()
    return turn.map(m=>{
        const meta=JSON.parse(m.metadata_json)
        let content=m.body
        if(m.role==='user'&&!desktop) content=conversation(content,owner)
        // chat.ts already removes session handles before persisting calls.
        if(m.role==='assistant'&&Array.isArray(meta.tool_calls)){
            for(const call of meta.tool_calls) calls.set(call.id,call.function)
        }
        if(m.role==='tool'){
            const name=calls.get(meta.tool_call_id)?.name
            if(name) content=projectResult(name,content,owner)
            calls.delete(meta.tool_call_id)
        }
        return {role:m.role,content,...(meta.tool_calls?{tool_calls:meta.tool_calls}:{}),
            ...(meta.tool_call_id?{tool_call_id:meta.tool_call_id}:{})}
    })
}
