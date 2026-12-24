import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {dirname,extname,join,resolve} from 'node:path'
import {hash} from '../domain/identity.js'
import {plain} from '../domain/safe-text.js'
import {sensitive} from '../domain/sensitive.js'
import {rows,type YueDatabase,type Row} from '../domain/types.js'
import {inside,safePath} from './manifest.js'

export interface MediaRoots {local?:string;meme?:string;packs?:string;destination?:string}
const maxBytes=10*1024*1024
export function checked(root:string,path:string){
    if(!root||/^[/\\]{2}/.test(root)||path.split(/[/\\]/).some(p=>!p||/[. ]$|[:*?"<>|\0]/.test(p))) throw Error('BLOCKED_PATH')
    const base=resolve(root)
    for(let p=base;dirname(p)!==p;p=dirname(p)){
        if(lstatSync(p,{throwIfNoEntry:false})?.isSymbolicLink()) throw Error('BLOCKED_PATH')
    }
    const file=safePath(base,path)
    if(lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink()) throw Error('BLOCKED_PATH')
    return file
}
export function image(root:string,path:string,cache=false){
    const file=checked(root,path)
    const st=lstatSync(file)
    if(!st.isFile()||st.size>maxBytes||!st.size||realpathSync.native(file).toLowerCase()!==file.toLowerCase()) throw Error('BLOCKED_FILE')
    const data=readFileSync(file)
    const ext=cache?'gif':extname(path).slice(1).toLowerCase().replace(/^jpeg$/,'jpg')
    const hex=data.subarray(0,12).toString('hex')
    const valid=ext==='png'?hex==='89504e470d0a1a0a0000000d'&&data.toString('ascii',12,16)==='IHDR'&&data.subarray(-8).toString('hex')==='49454e44ae426082':
        ext==='gif'?/^GIF8[79]a/.test(data.toString('latin1',0,6))&&data.length>13&&data.at(-1)===59:
        ext==='jpg'?hex.startsWith('ffd8ff')&&data.subarray(-2).toString('hex')==='ffd9':
        ext==='webp'&&hex.startsWith('52494646')&&hex.endsWith('57454250')&&data.readUInt32LE(4)+8===data.length
    if(!valid||data.length!==st.size) throw Error('BAD_IMAGE')
    return {data,ext,sha:hash(data),mime:'image/'+(ext==='jpg'?'jpeg':ext)}
}
function remote(url:string){
    const u=URL.parse(url)
    return u?.protocol==='https:'&&!u.username&&!u.password?u.href:null
}
function original(root:string,s:Row,roots:MediaRoots){
    if(s.availability==='blocked'&&!s.relative_path&&!s.id.startsWith('nk/')) throw Error('BLOCKED')
    const id=String(s.id)
    if(id.startsWith('nk/')){
        const key=id.slice(3)
        if(!/^[^/\\:]+\/[^/\\:]+$/.test(key)||key.includes('..')) throw Error('BLOCKED')
        const cache='assets/cache/nekowhale/'+id.replaceAll('/','_')
        if(roots.packs&&!existsSync(checked(root,cache))) return image(roots.packs,key+'.gif')
        return image(root,cache,true)
    }
    if(!s.relative_path) return
    if(id.startsWith('local/')){
        const local=roots.local??join(root,'assets','local','stickers')
        if(roots.local||existsSync(checked(local,id.slice(6)))) return image(local,id.slice(6))
    }
    if(roots.meme&&id.startsWith('meme/dsh-meme/')) return image(roots.meme,id.slice(14))
    return image(root,s.relative_path)
}
export function syncMedia(db:YueDatabase,root:string,roots:MediaRoots={}){
    if(roots.destination&&[root,roots.local,roots.meme,roots.packs].some(r=>r&&inside(r,roots.destination!))) throw Error('INVALID_MEDIA_ROOT')
    const stats={available:0,missing:0,duplicate:0,rejected:0,remote:0}
    const prior=new Map(rows(db,"select original,path,sha from sticker_media where state='available'").map(r=>[r.original,r]))
    const seen=new Set<string>()
    const save=db.prepare('insert or replace into sticker_media values(?,?,?,?,?,?,?)')
    for(const s of rows(db,"select * from stickers where scope='owner' order by id")){
        // Yue's own collection is never replaced by re-importing a legacy store.
        if(s.source==='yue-collection') continue
        let state:keyof typeof stats='missing',path=null,sha=null,size=null,mime=null
        try{
            let img
            try{img=original(root,s,roots)}
            catch(e){
                const old=prior.get(s.id)
                if(!old||!roots.destination||(e as NodeJS.ErrnoException).code!=='ENOENT') throw e
                img=image(roots.destination,old.path)
                if(img.sha!==old.sha) throw Error('CHANGED')
            }
            if(img){
                sha=img.sha
                size=img.data.length
                mime=img.mime
                path=sha+'.'+img.ext
                state=seen.has(sha)?'duplicate':'available'
                if(roots.destination&&state==='available'){
                    const file=checked(roots.destination,path)
                    mkdirSync(roots.destination,{recursive:true})
                    if(!existsSync(file)) writeFileSync(file,img.data,{flag:'wx'})
                    if(image(roots.destination,path).sha!==sha) throw Error('BAD_COPY')
                }
                seen.add(sha)
            }else if(remote(s.remote_url)) state='remote'
        }catch(e){
            state=(e as NodeJS.ErrnoException).code==='ENOENT'?'missing':'rejected'
        }
        stats[state]++
        if(s.relative_path||s.id.startsWith('nk/')) db.prepare('update stickers set availability=?,file_hash=? where id=?')
            .run(state==='rejected'?'blocked':state==='missing'?'missing':'available',sha,s.id)
        if(roots.destination) save.run(s.id,shortId(s),state,path,sha,size,mime)
    }
    return stats
}
export const shortId=(s:Row)=>'s'+hash(JSON.stringify([s.scope,s.id])).slice(0,16)
export function choices(db:YueDatabase,scope:string,now=Date.now(),dispatch=false){
    const frozen=new Set(rows(db,"select json_extract(payload_json,'$.expectedHash') h from deliveries where scope=? and action='sticker' and state in ('unknown','pending','sending')",scope).map(r=>r.h))
    const recent=rows(db,"select s.id,n.local_note,n.last_used_at from stickers s join sticker_notes n on s.id=n.sticker_id where scope=? and n.last_used_at>? order by n.last_used_at desc",scope,now-48*3600000)
    const notes=new Set(recent.map(r=>r.local_note.trim()).filter(Boolean))
    const used=new Set(recent.map(r=>r.id))
    return rows(db,'select s.*,m.state,m.sha,m.path,m.bytes,n.local_note,n.usage_hint,n.tags_json,n.last_used_at from stickers s left join sticker_media m on m.original=s.id left join sticker_notes n on n.sticker_id=s.id where s.scope=? order by n.last_used_at,s.id',scope).flatMap(s=>{
        const url=s.state==='remote'||!s.state&&!s.relative_path&&!['blocked','missing'].includes(s.availability)?remote(s.remote_url):null
        const expectedHash=url?hash(url):s.state==='available'?s.sha:null
        if(!expectedHash||used.has(s.id)||notes.has(s.local_note?.trim())||s.last_used_at>now-3600000||!dispatch&&frozen.has(expectedHash)) return []
        const note=[s.local_note||s.description,s.usage_hint,...JSON.parse(s.tags_json??'[]')].filter(Boolean).join(' · ')
        const description=sensitive(note)||/[\/\\]|\b(?:token|password|sk-)/i.test(note)?'表情':plain(note,180)
        return [{id:shortId(s),description,expectedHash,url,path:s.path,bytes:s.bytes,original:s.id,source:s.id.includes('/')?s.id.split('/')[0]:s.source,lastUsed:s.last_used_at}]
    })
}
export function resolveImage(db:YueDatabase,scope:string,root:string,p:Row){
    const blocked=rows(db,"select state from deliveries where scope=? and action='sticker' and state in ('sending','unknown','pending') and json_extract(payload_json,'$.expectedHash')=?",scope,p.expectedHash)
    if(blocked.length>1||blocked.some(r=>r.state!=='sending')) throw Error('FROZEN')
    const s=choices(db,scope,Date.now(),true).find(x=>x.id===p.stickerId&&x.expectedHash===p.expectedHash)
    if(!s) throw Error('DENIED')
    if(s.url) return s.url
    if(!root||!s.path.startsWith(s.expectedHash+'.')) throw Error('DENIED')
    const img=image(root,s.path)
    if(img.sha!==s.expectedHash||img.data.length!==s.bytes) throw Error('CHANGED')
    return 'base64://'+img.data.toString('base64')
}
