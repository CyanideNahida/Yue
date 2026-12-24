import {randomUUID} from 'node:crypto'
import {localLimit} from '../../media/image.js'
import type {SourceCache} from './media.js'
import {batchRows} from '../../context/wake.js'
import {redact} from '../../domain/sensitive.js'
import {one,rows,type Row,type YueDatabase} from '../../domain/types.js'
import type {Incoming} from './reserved2.js'

export type Trace={durationMs?:number;stepIndex?:number;callIndex?:number;label:string;body:string;reason?:string;status?:'running'|'done'|'failed'|'queued'|'skipped'|'uncertain'}
export type Round={modelMs?:number;waitMs?:number;stopReason?:import('../../core/chat.js').StopReason;hadToolFailure?:boolean;wakeFailed?:boolean;receivedAt?:number;startedAt?:number;finishedAt?:number;id?:string;turnId?:string;pendingSeqs?:number[];incoming?:string;incomingCount?:number;cacheHitRate?:number|null;due?:number;recall?:(Trace & import('../../context/visibility.js').RecallDetail)[];draft?:string;delivered?:number;start:number;reason:string;steps:Trace[];final?:string;metrics?:string}
export type Activity={managerGeneration?:number;revision:number;id:string;round?:Round;at:number;kind:string;label:string;summary:string}
export function messageIdentity(m:Partial<Incoming>){
    return m.msgId?'msg:'+m.msgId:m.sourceKey?'source:'+m.sourceKey:
        'legacy:'+JSON.stringify([m.speaker,m.seq??m.receivedAt,m.text,m.attachments])
}
export function recent(db:YueDatabase,id:string){
    const list=new Map<string,Incoming>()
    const add=(m:Incoming)=>list.set(messageIdentity(m),m)
    for(const r of rows(db,`select body,occurred_at from messages where scope='owner' and thread_id=? and role='user' order by seq desc limit 100`,id).reverse()){
        for(const m of batchRows(r.body)) add({receivedAt:r.occurred_at,...m} as Incoming)
    }
    const saved=one(db,"select value_json from kv where scope='owner' and key=?",'live.'+id)
    for(const m of JSON.parse(saved.value_json??'[]')) add(m)
    return [...list.values()].sort((a,b)=>Number(a.receivedAt)-Number(b.receivedAt)).slice(-100)
}
export function record(db:YueDatabase,id:string,m:Incoming,secrets:readonly string[]=[]){
    m={...m,text:redact(m.text,secrets)}
    db.prepare('insert or ignore into qq_incoming values(?,?,?,?)').run(id,messageIdentity(m),m.text,m.receivedAt??Date.now())
    const key='live.'+id
    const list=JSON.parse(one(db,"select value_json from kv where scope='owner' and key=?",key).value_json??'[]')
    db.prepare(`insert into kv values('owner',?,?,1,?) on conflict(scope,key) do update set
        value_json=excluded.value_json,revision=revision+1,updated_at=excluded.updated_at`)
        .run(key,JSON.stringify([...list,m].slice(-100)),Date.now())
}
type Bubble={id:string;at:number;role:string;text:string;quote?:string;reply:boolean;image?:string;imageAlt?:string;cached?:string[]}
function stickerBubble(db:YueDatabase,p:Row,root?:string){
    const s=one(db,`select m.*,n.local_note,s.description from stickers s
        left join sticker_media m on m.original=s.id left join sticker_notes n on n.sticker_id=s.id
        where s.scope='owner' and (m.short_id=? or s.id=?) order by m.short_id=? desc limit 1`,p.stickerId,p.stickerId,p.stickerId)
    const note=String(s.local_note?.trim()||s.description?.trim()||'')
    const label=note&&!/[\\/:]/.test(note)?'表情 · '+note.slice(0,80):'表情'
    if(root&&s.state==='available'&&s.bytes<=localLimit&&(!p.expectedHash||p.expectedHash===s.sha)&&
        /^s[0-9a-f]{16}$/.test(s.short_id)&&/^[a-f0-9]{64}\.(png|webp|gif|jpe?g)$/.test(s.path)&&s.path.startsWith(s.sha+'.')){
        return {text:label,imageAlt:label,image:'yue-media://stickers/'+encodeURIComponent(s.short_id)}
    }
    return {text:'['+label+']'}
}
export function transcript(db:YueDatabase,id:string,mediaRoot?:string,cache?:SourceCache):Bubble[]{
    const incoming=recent(db,id).map(m=>({id:'in:'+messageIdentity(m),at:Number(m.receivedAt),role:'user',cached:cache?.previews(m)??[],...(m.replyQuote?{quote:(m.replyQuote.speaker==='assistant'?'玥':m.replyQuote.speaker==='user'?'你':'对方')+' · '+m.replyQuote.text.slice(0,80)}:{}),text:m.text||'[附件]',reply:!!m.reply}))
    const outgoing=rows(db,`select delivery_id,updated_at,action,payload_json from deliveries where scope='owner' and channel='qq'
        and thread_id=? and state='confirmed' order by updated_at desc,rowid desc limit 100`,id).reverse().map(r=>{
        const p=JSON.parse(r.payload_json)
        const body=r.action==='sticker'?stickerBubble(db,p,mediaRoot):{text:r.action==='poke'?'[戳一戳]':String(p.text)}
        return {id:'out:'+r.delivery_id,at:Number(r.updated_at),role:'assistant',...body,reply:!!p.reply}
    })
    return [...incoming,...outgoing].sort((a,b)=>a.at-b.at).slice(-100)
}
const actions:Record<string,string>={
    inspect_execution:'查看最近的处理步骤',qq_memory_append:'留个念头',qq_memory_query:'回想话题',qq_memory_remove:'放下念头',qq_memory_clear:'清理话题',
    qq_get_message_images:'看消息里的图',qq_get_sticker_image:'看表情',qq_get_self_image:'看看自己的形象',qq_get_forward_msg:'查看合并转发',
    qq_collect_sticker:'收藏表情',qq_sticker_note:'补充表情备注',qq_social_state:'查看聊天状态',
    qq_get_my_recent_messages:'翻看自己的发言',qq_report_feedback:'留下本地反馈',link_read:'阅读链接',web_search:'查找公开资料',
    qq_get_unread_messages:'查看未读消息',qq_get_recent_messages:'翻看最近消息',qq_wait_for_messages:'等待新消息',
    qq_send_message:'发 QQ 消息',qq_send_burst:'连续发消息',qq_reply:'回复消息',qq_send_sticker:'发表情',
    qq_mark_read:'标为已读',qq_set_wake_config:'设定下次醒来',qq_send_poke:'戳一戳',qq_list_stickers:'挑表情',
    qq_get_prompt:'查看角色设定',qq_get_message_detail:'查看消息详情',memory_search:'查记忆目录',memory_expand:'翻看原话',memory_timeline:'按日期翻目录',memory_read:'读手写记忆',
    diary_read:'翻阅日记',memory_append:'补充记忆',diary_write:'写日记',card_write:'写记忆卡'
}
export function action(name:string){return actions[name]??'处理会话动作'}

// A credential may be split across SSE frames. Never publish its unfinished prefix.
export function previewThought(text:string,secrets:string[]){
    for(const key of secrets){
        if(!key) continue
        for(let n=Math.min(text.length,key.length-1);n>0;n--){
            if(text.endsWith(key.slice(0,n))){text=text.slice(0,-n);break}
        }
    }
    return redact(text,secrets)
}

export function roundMetrics(rate:number|null,output:number|null,wallMs:number,modelMs?:number,waitMs=0){
    const ms=modelMs??wallMs
    return '缓存命中率 '+(rate==null?'未知':Math.round(rate*100)+'%')+' · 模型 '+
        (output==null||ms<=0?'速度未知':(output*1000/ms).toFixed(1)+' token/s')+
        (waitMs>=1000?' · 含等待 '+Math.round(waitMs/1000)+' 秒':'')
}
export function completionLabel(round:Round){
    if(round.stopReason==='tool_limit') return round.delivered?'已送达，后续达到步数上限':'已达到工具上限'
    if(round.wakeFailed) return '唤醒配置未生效'
    return round.stopReason==='completed'?'已完成':'部分操作未完成'
}

export function recorder(round:Round,secrets:string[]){
    round.id??=randomUUID()
    let nextStep=0
    const hidden='[私人日记内容已隐藏]'
    const clean=(s:string)=>redact(secrets.reduce((v,k)=>k?v.replaceAll(k,hidden):v,s))
    return (reasoning:string,calls:{name:string;arguments:string}[],final?:string)=>{
        const stepIndex=nextStep++
        const entries=calls.map(c=>{
            let args:Row
            try{args=JSON.parse(c.arguments)??{}}catch{return {label:c.name,body:hidden}}
            const diary=c.name==='diary_write'
            const priv=diary&&(args.private||args.book&&!['owner','Yue-diary'].includes(args.book))
            if(priv) for(const v of [args.body,args.text]) if(typeof v==='string'&&v) secrets.push(v)
            const label=diary?priv?'写私人日记':'写公开日记':action(c.name)
            const body=diary?hidden:JSON.stringify(args,(k,v)=>/key|token|secret|authorization|password|^(?:url|file|path)$/i.test(k)?hidden:v,2)
            return {label:label+' · '+c.name,body}
        })
        if(reasoning.trim()) round.steps.push({stepIndex,callIndex:-1,label:'思考',body:reasoning})
        round.steps.push(...entries.map((entry,callIndex)=>({...entry,stepIndex,callIndex})))
        for(const e of round.steps){e.body=clean(e.body);e.label=clean(e.label)}
        if(final!==undefined) round.final=clean(final)
    }
}
