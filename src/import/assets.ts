import {existsSync,readFileSync,realpathSync} from 'node:fs'
import {hash,stableId} from '../domain/identity.js'
import {one,rows,type Row,type YueDatabase} from '../domain/types.js'
import {transaction} from '../db/transaction.js'
import {validateCanon} from '../persona/role-compiler.js'
import {safePath,scanLegacySource} from './manifest.js'
import {Reader,decode} from './reader.js'
import {indexLive} from '../memory/indexer.js'
import {archive} from './archive.js'
import {cards} from './cards.js'
import {syncMedia,type MediaRoots} from './media.js'
import {stickers} from './stickers.js'
import {dirname,join} from 'node:path'
import {candidates} from './candidates.js'

const presets='plugins/qq-agent-presets/presets/'
const paths={v2:presets+'qq-chat-v2.patch.yml',v1:presets+'qq-chat.patch.yml',role:'roles/玥.md',canon:'persona/canon.json',rules:'RULES.md'}

// Accept only the literal-strip dialect used by the two generated patches.
export function literalPrefix(text:string){
    const lines=text.replace(/^\uFEFF/,'').split(/\r\n?|\n/)
    const start=lines.findIndex(l=>/^ *- id: +persona *$/.test(l))
    if(start<0) throw Error('NO_PERSONA')
    for(let i=start+1;i<lines.length;i++){
        const line=lines[i]!
        if(/^ *- id:/.test(line)) break
        const indent=/^( *)prefix: *\|- *$/.exec(line)?.[1]
        if(indent===undefined) continue
        const out:string[]=[]
        let width=0
        for(const l of lines.slice(i+1)){
            if(/^ *$/.test(l)&&!width){out.push('');continue}
            const n=l.match(/^ */)![0].length
            if(l.trim()&&n<=indent.length) break
            width ||= n
            if(l.trim()&&n<width) throw Error('BAD_INDENT')
            out.push(l.slice(width))
        }
        const body=out.join('\n').replace(/\n+$/,'')
        if(body) return body
    }
    throw Error('BAD_PREFIX')
}

export function verifyRules(db:YueDatabase){
    const m=one(db,"select digest,entries from asset_manifests join kv on digest=json_extract(value_json,'$') where scope='owner' and key='assets.current'")
    if(m.digest&&hash(m.entries)!==m.digest) throw Error('MANIFEST_CORRUPT')
    const entries=JSON.parse(m.entries??'{}')
    const sealed:string[]=[],missing:string[]=[],runtime:string[]=[],archived:string[]=[]
    for(const [kind,name] of Object.entries({v2:'qq-chat-v2',role:'roles/玥.md',canon:'canon.json',wake:'wake',v1:'v1',rules:'RULES.md'})){
        const sha=entries[kind]
        if(!sha){missing.push(name);continue}
        const a=one(db,'select raw,body,body_sha from verbatim_assets where kind=? and sha=?',kind,sha)
        if(!a.body||hash(a.raw)!==sha||hash(a.body)!==a.body_sha) throw Error('ASSET_CORRUPT')
        const raw=Buffer.from(a.raw).toString('utf8')
        if((kind.startsWith('v')?literalPrefix(raw):raw)!==a.body) throw Error('ASSET_CORRUPT')
        if(kind==='wake'){
            const lines=JSON.parse(a.body)
            if(!Array.isArray(lines)||lines.length!==4||lines.some(l=>typeof l!=='string'||!l.trim())) throw Error('ASSET_CORRUPT')
        }
        sealed.push(name)
        if(kind==='v1'||kind==='rules') archived.push(name)
        else runtime.push(name)
    }
    return {complete:!missing.length,sealed,runtime,archived,missing}
}
export function hasPreset(root:string){return existsSync(safePath(root,paths.v2))}
export function bundle(db:YueDatabase){
    const m=one(db,"select digest,entries from asset_manifests join kv on digest=json_extract(value_json,'$') where scope='owner' and key='assets.current'")
    if(!m.digest){
        if(one(db,"select 1 active from kv where scope='owner' and key='assets.current'").active) throw Error('MISSING_MANIFEST')
        return
    }
    const entries=JSON.parse(m.entries)
    const read=(k:string)=>{
        const a=one(db,'select body,body_sha from verbatim_assets where kind=? and sha=?',k,entries[k])
        if(!a.body||hash(a.body)!==a.body_sha) throw Error('ASSET_CORRUPT')
        return String(a.body)
    }
    if(hash(m.entries)!==m.digest) throw Error('MANIFEST_CORRUPT')
    return {digest:m.digest,role:read('role'),canon:read('canon'),preset:read('v2'),wake:entries.wake?JSON.parse(read('wake')):[]}
}

export async function syncAssets(db:YueDatabase,root:string,live?:string,incremental=false,media:MediaRoots={},timestamp=Date.now(),skipMedia=false){
    if(incremental&&!live) throw Error('OWNER_THREAD_REQUIRED')
    root=realpathSync(root)
    const files=incremental?(await scanLegacySource(root)).files:[]
    return transaction(db,()=>{
        let added=0,changedFiles=0
        const entries:Record<string,string>={}
        for(const [kind,path] of Object.entries(paths)){
            const raw=readFileSync(safePath(root,path)),sha=hash(raw)
            const text=new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(raw)
            const body=kind.startsWith('v')?literalPrefix(text):text
            const canon=kind==='canon'?JSON.parse(decode(raw)):null
            if(!body.trim()||kind==='canon'&&!validateCanon(canon).valid) throw Error('INVALID_ASSET')
            entries[kind]=sha
            added+=Number(db.prepare('insert or ignore into verbatim_assets values(?,?,?,?,?,?,?)')
                .run(kind,path,sha,raw,body,hash(body),canon?JSON.stringify(canon):null).changes)
        }
        // Read only static string declarations, never load or execute bridge code.
        const path='src/bridge.js',source=safePath(root,path)
        if(existsSync(source)){
            const lines=decode(readFileSync(source)).split(/\r?\n/)
            const wake=['antiAiLine','styleBanLine','noOpsLine','proactiveLine'].map(name=>{
                const declaration=lines.find(l=>l.trimStart().startsWith('const '+name+' = '))
                const literal=declaration?.trim().split(' = ').slice(1).join(' = ').replace(/;$/,'')
                if(!literal||!(literal.startsWith('"')||/^'[^']*'$/.test(literal))) throw Error('WAKE_TEMPLATE_CHANGED')
                return JSON.parse(literal.startsWith("'")?'"'+literal.slice(1,-1).replaceAll('"','\\"')+'"':literal)
            })
            const body=JSON.stringify(wake),sha=hash(body)
            entries.wake=sha
            added+=Number(db.prepare("insert or ignore into verbatim_assets values('wake',?,?,?,?,?,null)")
                .run(path,sha,Buffer.from(body),body,sha).changes)
        }
        const json=JSON.stringify(entries),digest=hash(json)
        db.prepare('insert or ignore into asset_manifests values(?,?,?)').run(digest,json,timestamp)
        db.prepare("insert into kv values('owner','assets.current',?,1,?) on conflict(scope,key) do update set value_json=excluded.value_json,revision=revision+1,updated_at=excluded.updated_at where value_json<>excluded.value_json").run(JSON.stringify(digest),timestamp)
        const before=one(db,'select coalesce(max(seq),0) n from messages').n
        const counts=new Map<string,number>()
        for(const f of files){
            if(!['archive','cards','candidates','notes','stickers'].includes(f.kind)) continue
            const raw=readFileSync(safePath(root,f.path))
            if(hash(raw)!==f.sha256) throw Error('SOURCE_CHANGED')
            const previous=new Set(rows(db,`select locator,content_hash from source_records r join source_files f on f.id=r.file_id
                where f.relative_path=? and r.kind=?`,f.path,f.kind).map(r=>r.locator+':'+r.content_hash))
            const r=new Reader(db,f,raw,counts,previous)
            if(!db.prepare("insert or ignore into source_files values(?,'qq-bridge',?,?,?,'utf-8',?)").run(r.fileId,f.path,f.sha256,f.size,raw).changes) continue
            changedFiles++
            if(f.kind==='archive') archive(r,live?.slice(3)??'unbound')
            else if(f.kind==='cards') cards(r,JSON.parse(decode(raw)),true)
            else if(f.kind==='candidates') candidates(r)
            else stickers(r,JSON.parse(decode(raw)),root)
        }
        for(const m of rows(db,'select scope,id from messages where seq>?',before)) indexLive(db,m.scope,'message',m.id)
        if(live){
            const old=stableId('thread',live.slice(3))
            const owner=(id:string)=>one(db,"select external_key from threads where id=? and scope='owner' and channel='qq'",id).external_key
            if(!/^qq:private:\d+$/.test(live)||owner(live)!==live||owner(old)!==live.slice(3)) throw Error('INVALID_PREDECESSOR')
            db.prepare('insert or ignore into qq_predecessors values(?,?)').run(live,old)
            const social=safePath(root,'state/social-v2.json')
            if(existsSync(social)){
                const st=JSON.parse(decode(readFileSync(social))).conversations?.[live.slice(3)]
                if(st){
                    // Historical observations only. No agent token, pending queue or permissions.
                    const {lastReadThroughSeq,lastAiReplyAt,lastStickerAt,roundsSinceSticker}=st
                    const recent=(st.recentMessages??[]).filter((m:Row)=>m.isSelf===true&&typeof m.text==='string')
                        .slice(-8).map((m:Row)=>({time:m.time,text:m.text}))
                    db.prepare("insert or ignore into kv values('owner',?,?,1,?)")
                        .run('legacy.social.'+live,JSON.stringify({lastReadThroughSeq,lastAiReplyAt,lastStickerAt,roundsSinceSticker,recent}),timestamp)
                }
            }
        }
        const file=db.location()
        const stats=skipMedia?undefined:syncMedia(db,root,{...(file?{destination:join(dirname(file),'media','stickers')}:{}),...media})
        return {digest,added,changedFiles,media:stats,verification:verifyRules(db)}
    })
}
