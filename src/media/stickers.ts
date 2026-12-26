import {existsSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs'
import {transaction} from '../db/transaction.js'
import {plain} from '../domain/safe-text.js'
import {sensitive} from '../domain/sensitive.js'
import {one,type YueDatabase,type Row} from '../domain/types.js'
import {checked,image,shortId} from '../import/media.js'
import {ReadFailure,safeFetch,type Reader} from '../net/safe-fetch.js'
import {imageLimit,localLimit,verifyImage,type VerifiedImage} from './image.js'

function localText(s:unknown,limit:number){
    if(typeof s!=='string'||sensitive(s)||/https?:\/\/|\[CQ:|会话令牌|private_diary/i.test(s)) throw new ReadFailure('备注包含无效内容')
    return plain(s,limit)
}
function lookup(db:YueDatabase,scope:string,id:string){
    if(!/^s[0-9a-f]{16}$/.test(id)) throw new ReadFailure('请使用表情列表中的短编号')
    const row=one(db,'select s.*,m.path,m.sha,m.bytes,m.mime,m.state from sticker_media m join stickers s on s.id=m.original where s.scope=? and m.short_id=?',scope,id)
    if(!row.id||!['available','remote'].includes(row.state)) throw new ReadFailure('本地没有可用的这张表情')
    return row
}
export function localImage(root:string,s:Row){
    if(!s.path||!s.sha||!String(s.path).startsWith(s.sha+'.')) throw new ReadFailure('本地图片索引无效')
    const img=image(root,s.path)
    if(img.sha!==s.sha||img.data.length!==s.bytes) throw new ReadFailure('图片内容与收藏时不符')
    return verifyImage(img.data,s.mime,localLimit)
}
export async function stickerImage(db:YueDatabase,scope:string,root:string,id:string,signal:AbortSignal,read:Reader=safeFetch){
    const s=lookup(db,scope,id)
    if(s.state==='remote'){
        const response=await read(s.remote_url,{signal,maxBytes:imageLimit})
        return verifyImage(response.body,response.type)
    }
    return localImage(root,s)
}
export function selfImage(db:YueDatabase,scope:string,root:string){
    const s=one(db,"select m.* from sticker_media m join stickers s on s.id=m.original where s.scope=? and s.id like 'self/%' and m.state='available' order by m.original limit 1",scope)
    if(s.sha) return localImage(root,s)
    const fallback=verifyImage(readFileSync(new URL('../../../assets/icon.png',import.meta.url)))
    if(fallback.sha!=='10e2c1d7b384bbe850d91cd595635ae41e58593ac8467dbb7fd8834955e28617') throw new ReadFailure('默认形象校验失败')
    return fallback
}
export function stickerNote(db:YueDatabase,scope:string,args:Row){
    const id=args.stickerId??args.id
    const s=lookup(db,scope,id)
    if(args.note===undefined&&args.tags===undefined&&args.usage===undefined) throw new ReadFailure('请提供备注、标签或用法')
    if(args.tags!==undefined&&(!Array.isArray(args.tags)||args.tags.length>12)) throw new ReadFailure('标签应为最多 12 项的列表')
    const note=args.note===undefined?null:localText(args.note,200)
    const usage=args.usage===undefined?null:localText(args.usage,200)
    const tags=args.tags===undefined?null:JSON.stringify([...new Set(args.tags.map((tag:unknown)=>localText(tag,30)).filter(Boolean))])
    db.prepare("insert or ignore into sticker_notes(sticker_id) values(?)").run(s.id)
    db.prepare('update sticker_notes set local_note=coalesce(?,local_note),usage_hint=coalesce(?,usage_hint),tags_json=coalesce(?,tags_json) where sticker_id=?')
        .run(note,usage,tags,s.id)
    return {ok:true,stickerId:id,localOnly:true}
}
export function collectSticker(db:YueDatabase,scope:string,root:string,src:VerifiedImage,remark:unknown='',at=Date.now()){
    const note=localText(remark,80),img=verifyImage(src.data,src.mime)
    if(img.sha!==src.sha||!root||scope!=='owner') throw new ReadFailure('无效的收藏来源')
    const existing=one(db,"select m.* from sticker_media m join stickers s on s.id=m.original where s.scope=? and m.sha=? and m.state='available' limit 1",scope,img.sha)
    if(existing.original){
        localImage(root,existing)
        return {ok:true,stickerId:existing.short_id,duplicate:true,localOnly:true}
    }
    const id='collected/'+img.sha,short=shortId({id,scope}),name=img.sha+'.'+img.ext
    const path=checked(root,name)
    mkdirSync(root,{recursive:true})
    let created=false
    try{
        if(!existsSync(path)){
            writeFileSync(path,img.data,{flag:'wx',flush:true,mode:0o600})
            created=true
        }
        localImage(root,{path:name,sha:img.sha,bytes:img.data.length,mime:img.mime})
        transaction(db,()=>{
            db.prepare("insert into stickers(id,scope,source,root_key,relative_path,file_hash,animated,byte_size,availability,created_at,updated_at) values(?,?,'yue-collection','stickers',?,?,?,?,'available',?,?)")
                .run(id,scope,name,img.sha,Number(img.animated),img.data.length,at,at)
            db.prepare("insert into sticker_media values(?,?,'available',?,?,?,?)").run(id,short,name,img.sha,img.data.length,img.mime)
            db.prepare("insert into sticker_notes(sticker_id,local_note) values(?,?)").run(id,note)
        })
    }catch(e){
        if(created) unlinkSync(path)
        throw e
    }
    return {ok:true,stickerId:short,duplicate:false,localOnly:true}
}

/** Input is already ordered unused first, then least recently used. Rotate
 * unused ties once per turn and interleave packs in eight-item groups. */
export function stickerPage(entries:Row[],query:string,args:Row,seed:number){
    const offset=Number(args.offset??args.cursor??0)
    if(!Number.isSafeInteger(offset)||offset<0) throw new ReadFailure('请使用有效的表情页码')
    const limit=Math.min(100,Math.max(1,Math.floor(Number(args.limit)||60)))
    const label=(entry:Row)=>(entry.original+' '+entry.description).toLowerCase()
    const exact=entries.filter(e=>label(e).includes(query))
    const terms=[...new Set(query.trim().split(/\s+/))]
    const tiers=new Map<number,Row[]>([[0,exact]])
    if(!exact.length&&terms.length>1){
        for(const entry of entries){
            const text=label(entry)
            const score=terms.filter(term=>text.includes(term)).length
            if(!score) continue
            if(!tiers.has(score)) tiers.set(score,[])
            tiers.get(score)!.push(entry)
        }
    }
    const ranked=[...tiers].sort(([a],[b])=>b-a)
    const total=ranked.reduce((n,[,list])=>n+list.length,0)
    const items=[]
    let index=0
    page:for(const [,list] of ranked){
        for(const item of interleave(list,seed)){
            if(index++<offset) continue
            items.push(item)
            if(items.length===limit) break page
        }
    }
    const hasMore=offset+items.length<total
    return {items,total,offset,hasMore,nextOffset:hasMore?offset+items.length:null}
}

function* interleave(entries:Row[],seed:number){
    const packs=new Map<string,Row[]>()
    for(const entry of entries){
        const key=entry.source||'other'
        if(!packs.has(key)) packs.set(key,[])
        packs.get(key)!.push(entry)
    }
    const pools=Array.from(packs,([key,list])=>{
        const firstUsed=list.findIndex(s=>s.lastUsed)
        const rotate=seed%Math.max(1,firstUsed<0?list.length:firstUsed)
        const end=firstUsed<0?list.length:firstUsed
        const rotated=list.slice(rotate,end).concat(list.slice(0,rotate),list.slice(end))
        return {key,list:rotated,index:0,weight:key==='meme'?45:key==='self'?25:30,count:0}
    })
    for(let i=0;i<entries.length;i++){
        if(i%8===0) for(const p of pools) p.count=0
        const available=pools.filter(p=>p.index<p.list.length)
        const capped=available.filter(p=>p.count<(p.key==='meme'?3:p.key==='self'?1:Infinity))
        const quota=['meme','self','meme'][i%8]
        const pick=capped.find(p=>p.key===quota)??(capped.length?capped:available)
            .sort((a,b)=>(a.count+1)/a.weight-(b.count+1)/b.weight)[0]!
        pick.count++
        const {id,description}=pick.list[pick.index++]!
        yield {id,description}
    }
}
