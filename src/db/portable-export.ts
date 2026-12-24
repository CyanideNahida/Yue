import {gzipSync,gunzipSync} from 'node:zlib'
import {createHash,randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,rmSync,renameSync} from 'node:fs'
import {one,rows,type Row,type YueDatabase} from '../domain/types.js'
import {collectSecrets,redact} from '../domain/sensitive.js'
import type {Config} from '../desktop/config.js'
import {openDatabase} from './open.js'
import {migrate,verifyDatabase} from './migrate.js'
import {backupDatabase} from './backup.js'
import {transaction} from './transaction.js'
import {rebuildSearchIndex} from '../memory/indexer.js'

const sha=(s:string)=>createHash('sha256').update(s).digest('hex')
const owner="scope='owner'"
const card="card_id in (select id from memory_cards where scope='owner')"
const tables:Record<string,string>={
    threads:owner,messages:owner,memory_cards:owner,card_mentions:card,card_evidence:card,card_conflicts:card,
    episodes:owner+" and kind!='private_diary'",qq_predecessors:"live in (select id from threads where scope='owner')",
    deliveries:owner+" and state='confirmed'",qq_incoming:"thread_id in (select id from threads where scope='owner')"
}
function completion(r:Row){
    if(r.scope!=='owner'||!/^(weekly|reflection)\.(?:qq:private:\d+|desktop(?::main)?)\.\d{4}-\d\d-\d\d$/.test(r.key)) return false
    const v=JSON.parse(r.value_json)
    return v===true||r.key.startsWith('weekly.')&&Array.isArray(v)&&v.length<=8&&v.every(x=>typeof x==='string'&&/^(?:[a-f0-9-]{36}|[a-f0-9]{64})$/i.test(x))
}
export function exportPortable(db:YueDatabase,file:string,c:Config){
    const secrets=collectSecrets(c)
    const binding=one(db,"select value_json from kv where scope='owner' and key='owner.bound_qq'").value_json
    if(binding&&JSON.parse(binding)!==c.qq.ownerQQ) throw Error('OWNER_QQ_BOUND')
    const data:Record<string,Row[]>={}
    for(const [name,where] of Object.entries(tables)){
        data[name]=rows(db,'select * from '+name+' where '+where+' order by rowid')
        for(const r of data[name]!){
            if(name==='messages') delete r.seq
            if(name==='deliveries'){
                const p=JSON.parse(r.payload_json)
                for(const k of ['throughSeq','answeredThroughSeq','fromSeq']) delete p[k]
                r.payload_json=JSON.stringify(p)
            }
            if(name==='episodes') r.source_record_id=null
            if(name==='card_evidence'&&r.record_id){
                r.legacy_ref??=r.record_id
                r.record_id=null
            }
            for(const [k,v] of Object.entries(r)) if(typeof v==='string'){
                if(k.endsWith('_json')) r[k]=JSON.stringify(JSON.parse(v),(key,x)=>/token|apiKey|password|secret/i.test(key)?undefined:typeof x==='string'?redact(x,secrets):x)
                else r[k]=redact(v,secrets)
            }
            if(name==='deliveries') r.payload_hash=sha(r.payload_json)
        }
    }
    data.kv=rows(db,"select * from kv where scope='owner' and (key glob 'weekly.*' or key glob 'reflection.*')").filter(completion)
    const config={theme:c.theme,softCompactTokens:c.softCompactTokens,keepRecentTurns:c.keepRecentTurns,autoCompact:c.autoCompact}
    const media={custom:[c.yueAvatar,c.userAvatar,c.chatBg].filter(Boolean).map(x=>redact(x!,secrets)),
        stickers:rows(db,"select sha,bytes,mime from sticker_media join stickers on original=id where scope='owner' and state='available'")}
    const payload=JSON.stringify({data,config,media,owner:sha(c.qq.ownerQQ)})
    if(secrets.some(s=>s.length>=6&&payload.includes(s))) throw Error('PACK_INVALID')
    
    const manifest={schema:1,format:'Yue-0.3.2',sha256:sha(payload)}
    const tmp=file+'.'+randomUUID()
    try{
        const bytes=Buffer.from(JSON.stringify({'manifest.json':manifest,payload}))
        if(bytes.length>512*1024*1024) throw Error('PACK_INVALID')
        writeFileSync(tmp,gzipSync(bytes),{flag:'wx'})
        renameSync(tmp,file)
    }finally{rmSync(tmp,{force:true})}
    return file
}
function populate(db:YueDatabase,data:Record<string,Row[]>){
    db.exec('pragma defer_foreign_keys=on')
    for(const [table,where] of Object.entries(tables)){
        const fields=rows(db,'pragma table_info('+table+')').map(x=>x.name).filter(k=>table!=='messages'||k!=='seq')
        const stmt=db.prepare('insert '+(table==='threads'?'or ignore ':'')+'into '+table+'('+fields.join(',')+') values('+fields.map(()=>'?').join(',')+')')
        for(const row of data[table]!){
            if(table==='episodes'&&!Object.hasOwn(row,'committed_at')) row.committed_at=null
            if(fields.some(k=>!Object.hasOwn(row,k))) throw Error('PACK_INVALID')
            stmt.run(...fields.map(k=>row[k]))
        }
        if(one(db,'select count(*) n from '+table+' where '+where).n<data[table]!.length) throw Error('PACK_INVALID')
    }
    for(const r of data.kv??[]){
        if(!completion(r)) throw Error('PACK_INVALID')
        db.prepare("insert into kv values('owner',?,?,1,?)").run(r.key,r.value_json,r.updated_at)
    }
    rebuildSearchIndex(db)
    const report=verifyDatabase(db)
    if(!report.integrityCheck||report.foreignKeyViolations) throw Error('PACK_INVALID')
}
export async function restorePortable(db:YueDatabase,file:string,dir:string,qq:string,apply?:(prefs:Row)=>void){
    const root=join(dir,'staging')
    mkdirSync(root,{recursive:true})
    const stage=mkdtempSync(join(root,'pack-'))
    try{
        const raw=gunzipSync(readFileSync(file),{maxOutputLength:512*1024*1024})
        const path=join(stage,'package.json')
        writeFileSync(path,raw)
        const {'manifest.json':m,payload}=JSON.parse(readFileSync(path,'utf8'))
        if(m?.format!=='Yue-0.3.2'||m.schema!==1||m.sha256!==sha(payload)) throw Error('PACK_INVALID')
        const {data,config,owner:identity}=JSON.parse(payload)
        const binding=one(db,"select value_json from kv where scope='owner' and key='owner.bound_qq'").value_json
        if(identity!==sha(qq)||binding&&JSON.parse(binding)!==qq) throw Error('OWNER_QQ_BOUND')
        const {theme,softCompactTokens,keepRecentTurns,autoCompact}=config
        if(!['navy','light','dark'].includes(theme)||typeof autoCompact!=='boolean'||!Number.isInteger(softCompactTokens)||!Number.isInteger(keepRecentTurns)||softCompactTokens<60000||softCompactTokens>700000||keepRecentTurns<6||keepRecentTurns>40) throw Error('PACK_INVALID')
        const copy=openDatabase(join(stage,'check.db'))
        try{
            migrate(copy)
            copy.exec("insert into scopes values('owner','yue','owner','owner',0)")
            transaction(copy,()=>populate(copy,data))
        }finally{copy.close()}
        const backups=join(dir,'backups')
        mkdirSync(backups,{recursive:true})
        const backup=join(backups,'before-restore-'+randomUUID()+'.db')
        await backupDatabase(db,backup)
        transaction(db,()=>{
            db.exec(`pragma defer_foreign_keys=on;
                delete from kv where scope='owner' and (key glob 'weekly.*' or key glob 'reflection.*' or key glob 'empty.reflection.*' or key glob '*.retry' or key like 'context.active.%' or key like 'live.%' or key like 'activity.%' or key='qq.social_v2');
                delete from recall_traces where scope='owner';
                delete from compression_jobs where thread_id in (select id from threads where scope='owner');
                delete from revision_segments where scope='owner';
                delete from context_revisions where scope='owner';
                delete from segment_episode where segment_id in (select id from segments where scope='owner');
                delete from segments where scope='owner';
                delete from episode_rollup_sources where rollup_id in (select id from episode_rollups where scope='owner');
                delete from episode_rollups where scope='owner';
                update candidates set promoted_card_id=null where scope='owner';
                delete from deliveries where scope='owner';`)
            for(const [name,where] of Object.entries(tables).reverse()) if(name!=='threads') db.exec('delete from '+name+' where '+where)
            for(const r of data.episodes) db.prepare('delete from invalid_episodes where id=?').run(r.id)
            db.prepare("insert or ignore into kv values('owner','owner.bound_qq',?,1,?)").run(JSON.stringify(qq),Date.now())
            populate(db,data)
            apply?.({theme,softCompactTokens,keepRecentTurns,autoCompact})
        })
        return backup
    }catch(e){
        if(e instanceof Error&&e.message==='OWNER_QQ_BOUND') throw e
        throw Error('PACK_INVALID')
    }finally{
        try{rmSync(stage,{recursive:true,force:true,maxRetries:3})}catch{console.warn('临时换机文件未清理，请检查本机数据目录。')}
    }
}
