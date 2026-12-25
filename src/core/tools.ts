import {inspectExecution} from '../ops/execution-archive.js'
import {randomUUID} from 'node:crypto'
import {one,rows,type Row,type YueDatabase} from '../domain/types.js'
import {browseTimeline,catalogSearch,expandMemory,ownerAccess,ownerDesktop} from '../memory/drilldown.js'
import {resolveScope} from '../domain/policy.js'
import {hash} from '../domain/identity.js'
import {indexLive} from '../memory/indexer.js'
import type {Match} from '../memory/recall.js'
import {directSpeech} from '../reflection/evidence.js'
import {grounded,safe,saveFacts} from '../compression/guard.js'

import {forbidden,forbiddenPhrases} from '../domain/rules.js'
export {ownerDesktop}
export interface Access {dataDir?:string;principalId:string;threadId:string;asOf:number;diaryCheck?:boolean}
const string={type:'string'}
function tool(name:string,properties:Row,required:string[]=[]){
    return {type:'function',function:{name,parameters:{type:'object',properties,required,additionalProperties:false}}}
}
export const tools=[
    tool('inspect_execution',{limit:{type:'integer',minimum:1,maximum:10}}),
    tool('memory_read',{limit:{type:'integer'}}),tool('memory_append',{body:string,text:string}),
    tool('memory_search',{text:string,fromDate:string,toDate:string,kind:{type:'string',enum:['all','card','episode','message']},limit:{type:'integer',minimum:1,maximum:8}},['text']),
    tool('memory_expand',{id:string,radius:{type:'integer',minimum:1,maximum:15},offset:{type:'integer',minimum:0}},['id']),
    tool('memory_timeline',{fromDate:string,toDate:string,limit:{type:'integer',minimum:1,maximum:20}}),
    tool('card_write',{triggers:{type:'array',items:{type:'string',minLength:2,maxLength:16},maxItems:12},body:string,subject_key:string,predicate_key:string,topic:string},['body']),
    tool('handoff_write',{body:string},['body']),
    tool('diary_read',{book:{type:'string',enum:['owner']},limit:{type:'integer',minimum:1,maximum:20,description:'返回最近几篇公开日记（默认 3 篇，最多 20 篇）'}}),tool('diary_write',{body:string,text:string,book:string,private:{type:'boolean'}})
]
export function memoryTail(db:YueDatabase,q:Access){
    if(!ownerAccess(db,q)) return ''
    return rows(db,"select body from episodes where kind='legacy_memory' and scope=? and created_at<=? order by rowid desc limit 12",resolveScope(db,q).scope,q.asOf)
        .reverse().map(r=>r.body).join('\n').slice(-4000)
}
export function diary(db:YueDatabase,q:Access){
    return recentPublicDiary(db,q,3).map(body=>body.slice(-400))
}
function recentPublicDiary(db:YueDatabase,q:Access,limit:number){
    if(!ownerAccess(db,q)) return []
    return rows(db,`select body from episodes where scope=? and kind='diary' and (thread_id is null or thread_id=?)
        and created_at<=? order by created_at desc,rowid desc limit ?`,resolveScope(db,q).scope,q.threadId,q.asOf,limit).map(r=>String(r.body))
}
export function search(db:YueDatabase,q:Access,text:string,sources?:Map<string,string>,matches?:Match[]){
    return catalogSearch(db,q,{text},matches).map(({id,body,kind})=>{
        sources?.set(id,kind)
        return {id,body}
    })
}
export function addEpisode(db:YueDatabase,scope:string,thread:string|null,kind:string,body:string,at:number,start?:number,end?:number){
    const id=randomUUID()
    db.prepare('insert into episodes(id,scope,thread_id,kind,body,started_at,ended_at,created_at,content_hash,committed_at) values(?,?,?,?,?,?,?,?,?,?)')
        .run(id,scope,thread,kind,body,start??at,end??null,at,hash(body),kind==='diary'||kind==='private_diary'?Date.now():null)
    if(kind!=='private_diary') indexLive(db,scope,'episode',id)
    return id
}
function speechLines(m:Row):Row[]{
    let parts:Row[]=[{text:m.body}]
    try{
        const parsed=JSON.parse(m.body)
        if(Array.isArray(parsed)) parts=parsed
        else if(parsed&&typeof parsed==='object') return []
    }catch{/* Plain QQ text. */}
    return parts.flatMap(p=>{
        if(typeof p?.text!=='string'||p.forward||p.forwarded||p.forwardId||p.tool_calls||p.private||
            (p.role&&p.role!=='user')||(p.type&&!['text','message'].includes(p.type))) return []
        if(/(?:\[|【)?(?:合并转发|转发消息|转发记录|转发内容|工具返回|工具结果|工具输出|私密日记)|^(?:转发|tool|system|工具)[:：]|\[(?:转发|工具|附件|表情|QQ表情|face|emoji)/i.test(p.text.trim())) return []
        return directSpeech(p.text).split('\n').filter(s=>safe(s)&&/[\p{L}\p{N}]/u.test(s)).map(body=>({...m,body}))
    })
}
export function executeTool(db:YueDatabase,q:Access,name:string,a:Row){
    const {scope}=resolveScope(db,q)
    if(name==='memory_write') name='memory_append'
    if(!ownerAccess(db,q)&&name!=='memory_search') throw Error('ACCESS_DENIED')
    if(name==='inspect_execution'){
        if(q.diaryCheck||Object.keys(a).some(k=>k!=='limit')) throw Error('ACCESS_DENIED')
        return q.dataDir?inspectExecution(q.dataDir,q.threadId,a.limit):[]
    }
    if(name==='diary_write'&&q.diaryCheck&&['self','Yue-diary-private'].includes(a?.book)) a={...a,book:'owner',private:true}
    if(name==='diary_write'&&q.diaryCheck&&a?.book==='Yue-diary') a={...a,book:'owner'}
    if(a?.book!==undefined&&a.book!=='owner') throw Error('ACCESS_DENIED')
    if(a?.limit!==undefined&&(!Number.isInteger(a.limit)||a.limit<1||a.limit>20000)) throw Error('INVALID_LIMIT')
    if(['memory_append','diary_write'].includes(name)&&a?.text!==undefined){
        if(a.body!==undefined) throw Error('AMBIGUOUS_BODY')
        a={...a,body:a.text}
    }
    if(name==='diary_write'&&a?.private===undefined) a={...a,private:false}
    const schema=tools.find(t=>t.function.name===name)?.function.parameters
    if(!schema||!a||typeof a!=='object'||Array.isArray(a)||schema.required.some(k=>!Object.hasOwn(a,k))||
        Object.keys(a).some(k=>!Object.hasOwn(schema.properties,k)||(schema.properties[k].type==='array'?!Array.isArray(a[k]):schema.properties[k].type==='integer'?!Number.isInteger(a[k]):typeof a[k]!==schema.properties[k].type))) throw Error('INVALID_TOOL')
    if(['diary_write','memory_append'].includes(name)&&forbidden(String(a.body),forbiddenPhrases(db))) throw Error('FORBIDDEN_PHRASE')
    if(name==='memory_search') return catalogSearch(db,q,{...a,text:a.text})
    if(name==='memory_expand') return expandMemory(db,q,{...a,id:a.id})
    if(name==='memory_timeline') return browseTimeline(db,q,a)
    if(name==='memory_read'&&ownerAccess(db,q)) return memoryTail(db,q).slice(-(a.limit??4000))
    if(name==='memory_append'&&ownerAccess(db,q)&&safe(a.body)) return addEpisode(db,scope,null,'legacy_memory',a.body,q.asOf)
    if(name==='diary_read'){
        if(!ownerAccess(db,q)) throw Error('ACCESS_DENIED')
        if(a.limit>20) throw Error('INVALID_LIMIT')
        return recentPublicDiary(db,q,a.limit??3).map(body=>Array.from(body).slice(0,1200).join(''))
    }
    if(!safe(a.body)||!safe(JSON.stringify(a))) throw Error('UNSAFE_WRITE')
    if(name==='card_write'){
        if(/^\s*(?:\[(?:CQ:|QQ |表情|图片|附件|转发|工具|文件|语音|视频|动画表情)|(?:转发|工具|tool|system)[:：])/i.test(a.body)) throw Error('UNSAFE_WRITE')
        const recent=rows(db,`select id,role,body,occurred_at from messages where thread_id=? and scope=? and role='user'
            and occurred_at<=? and coalesce(json_extract(metadata_json,'$.failed'),0)=0
            and json_type(metadata_json,'$.tool_calls') is null order by seq desc limit 32`,q.threadId,scope,q.asOf)
        const qq=/^qq:private:\d+$/.test(q.threadId)||/^\s*\[\s*\{/.test(recent[0]?.body??'')
        const incoming=qq?rows(db,`select 'in:'||json_array(thread_id,identity) id,'user' role,body,occurred_at
            from qq_incoming where thread_id=? and occurred_at<=? order by occurred_at desc,rowid desc limit 64`,q.threadId,q.asOf):[]
        const source=qq?[...incoming,...recent].flatMap(speechLines):recent.slice(0,1)
        const fact=(m:Row)=>({...a,speaker:'user',sourceMessageIds:[m.id]})
        const m=source.find(row=>grounded(fact(row),[row]))
        if(!m) throw Error('NO_EVIDENCE')
        const ids=saveFacts(db,scope,q.asOf,[m],[fact(m)])
        if(!ids.length) throw Error('NO_EVIDENCE')
        return ids
    }
    if(name==='handoff_write') return addEpisode(db,scope,q.threadId,'handoff',a.body,q.asOf)
    if(name!=='diary_write'||!ownerAccess(db,q)||(a.private&&!q.diaryCheck)) throw Error('ACCESS_DENIED')
    if(q.diaryCheck){
        const start=Math.floor((q.asOf+28800000)/86400000)*86400000-28800000
        if(one(db,`select 1 ok from episodes e join scopes s on s.id=e.scope where s.principal_id=? and e.kind=?
            and e.created_at>=? and e.created_at<? limit 1`,q.principalId,a.private?'private_diary':'diary',start,start+86400000).ok) return {ok:true,status:'already_written',note:'今日该本已保存，无需重写或回读。'}
    }
    if(!a.private) return addEpisode(db,scope,null,'diary',a.body,q.asOf)
    let id=one(db,"select id from scopes where principal_id=? and kind='private_diary' and brain_id='yue'",q.principalId).id
    if(!id){
        id=randomUUID()
        db.prepare("insert into scopes values(?,'yue','private_diary',?,?)").run(id,q.principalId,q.asOf)
    }
    return addEpisode(db,id,null,'private_diary',a.body,q.asOf)
}
