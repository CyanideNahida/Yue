import {clip,plain} from '../../domain/safe-text.js'
import {redact} from '../../domain/sensitive.js'
import type {Row} from '../../domain/types.js'

export type VisualKind='image'|'face'|'sticker'
export type Attachment={kind:VisualKind;index:number;faceId?:string;subType?:string;emojiId?:string;emojiPackageId?:string}
export type Source=Attachment&{url?:string;inline?:string;fileId?:string}
export type MessageParts={text:string;reply:string;at:boolean;media:string[];attachments:Attachment[];forwardIds:string[];sources:Source[]}
export function forwardId(value:unknown){
    return (typeof value==='number'||typeof value==='string')&&/^[\w:.@+=/-]{1,256}$/.test(String(value))?String(value):''
}
function cqDecode(raw:string){
    return raw.replace(/&#91;/g,'[').replace(/&#93;/g,']').replace(/&#44;/g,',').replace(/&amp;/g,'&')
}
function cqSegments(raw:string){
    const parts:Row[]=[]
    let offset=0
    for(const match of raw.matchAll(/\[CQ:([a-z_]+)(,[^\[\]]*)?\]/ig)){
        if(parts.length>=256) break
        if(match.index>offset) parts.push({type:'text',data:{text:cqDecode(raw.slice(offset,match.index))}})
        const pairs=(match[2]??'').split(',').slice(1,36).flatMap(s=>{
            const p=s.indexOf('=')
            return p<1?[]:[[s.slice(0,p),cqDecode(s.slice(p+1))]]
        })
        parts.push({type:match[1]!.toLowerCase(),data:Object.fromEntries(pairs)})
        offset=match.index+match[0].length
    }
    if(offset<raw.length&&parts.length<256) parts.push({type:'text',data:{text:cqDecode(raw.slice(offset))}})
    return parts
}
function segments(message:unknown,raw:unknown){
    if(Array.isArray(message)&&message.length) return message.slice(0,256)
    if(message&&typeof message==='object'&&'type' in message) return [message]
    const s=typeof message==='string'&&message?message:typeof raw==='string'?raw:''
    return cqSegments(s.slice(0,128*1024))
}
const ident=(v:unknown)=>typeof v==='string'||typeof v==='number'?String(v):''
// Signed transport URLs and file handles live only in the bounded in-process
// source cache. All persisted and model-facing views use attachment indexes.
export function parseSegments(message:unknown,raw?:unknown,self?:unknown):MessageParts{
    const out:MessageParts={text:'',reply:'',at:false,media:[],attachments:[],forwardIds:[],sources:[]}
    const text:string[]=[]
    for(const segment of segments(message,raw)){
        if(typeof segment==='string'){text.push(segment);continue}
        if(!segment||typeof segment!=='object') continue
        const type=segment.type,d=segment.data??{}
        if(type==='text'){text.push(ident(d.text));continue}
        if(type==='reply'){out.reply=plain(ident(d.id),80);continue}
        if(type==='at'){
            const target=ident(d.qq)
            if(target&&target===ident(self)) out.at=true
            text.push(out.at?'[提到了你]':'[提及]')
            continue
        }
        if(type==='forward'){
            const id=forwardId(d.id??d.res_id??d.file_id??d.forward_id)
            if(id&&!out.forwardIds.includes(id)) out.forwardIds.push(id)
            out.media.push('forward')
            text.push(id?'[转发消息 id='+id+']':'[合并转发，缺少编号]')
            continue
        }
        const file=ident(d.file??d.file_id??d.filename)
        const url=ident(d.url??d.src)||file
        const video=type==='image'&&[file,url].some(s=>/\.(?:mp4|mov|mkv|avi|webm|flv)(?:$|\?)/i.test(s))
        if(['image','face','mface','sticker','market_face'].includes(type)&&!video){
            const subType=ident(d.sub_type??d.subType??d.subtype)
            const emoji=ident(d.emoji_id??d.emojiId)||/^[\da-f]{2}-([\da-f]{32})\.gif$/i.exec(file)?.[1]||''
            const face=ident(d.id??d.face_id)
            const pack=ident(d.emoji_package_id??d.emojiPackageId)
            const sticker=type!=='image'||subType==='1'||!!emoji||d.type==='show'||/表情|动图/.test(ident(d.summary))
            const kind=type==='face'?'face':sticker?'sticker':'image'
            const meta:Attachment={kind,index:out.sources.length+1}
            if(/^\d{1,8}$/.test(face)&&kind==='face') meta.faceId=face
            if(/^\d{1,3}$/.test(subType)) meta.subType=subType
            if(/^[\w-]{1,80}$/.test(emoji)) meta.emojiId=emoji
            if(/^[\w-]{1,80}$/.test(pack)) meta.emojiPackageId=pack
            const source:Source={...meta}
            if(/^https?:\/\//i.test(url)&&url.length<=4096) source.url=url
            if(/^base64:\/\//.test(file)&&file.length<=11200000) source.inline=file.slice(9)
            const opaque=ident(d.file_id)||file
            if(/^[a-z\d_-][\w.-]{0,191}$/i.test(opaque)) source.fileId=opaque
            out.media.push(kind)
            out.sources.push(source)
            out.attachments.push(meta)
            text.push('['+(kind==='image'?'图片':kind==='face'?'QQ 表情':'表情包')+' '+meta.index+']')
            continue
        }
        const other=video?'video':ident(type)
        const label=({record:'语音',video:'视频',file:'文件',json:'卡片消息',xml:'卡片消息',poke:'戳一戳'} as Record<string,string>)[other]
        if(typeof label==='string'){out.media.push(other);text.push('['+label+']')}
    }
    out.text=clip(redact(text.join('')),8000)
    return out
}
