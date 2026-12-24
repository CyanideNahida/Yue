import { openDatabase, type YueDatabase } from '../db/open.js'
import { migrate } from '../db/migrate.js'
import { shanghai } from '../domain/time.js'

export const access = {principalId:'owner',threadId:'desktop',asOf:shanghai('2026-12-24','18:00')}
export function isolated<T>(fallback:boolean, run:(db:YueDatabase)=>T){
    const db=openDatabase(':memory:',{searchMode:fallback?'fallback':'fts5'})
    try {
        migrate(db)
        db.exec(`insert into scopes values ('owner','yue','owner','owner',0),('other','yue','group','guest',0),
            ('private_diary','yue','private_diary','owner',0);
            insert into threads values ('desktop','owner','desktop',null,0),('qq','owner','qq',null,0),
            ('group','other','qq',null,0)`)
        return run(db)
    } finally {db.close()}
}

export function writers(db:YueDatabase){
    const msg=db.prepare(`insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at)
        values(?,?,?,?,'user',?,?,?,?)`)
    const ep=db.prepare(`insert into episodes(id,scope,thread_id,kind,body,started_at,ended_at,content_hash,created_at)
        values(?,?,?,?,?,?,?,?,?)`)
    const link=db.prepare("insert into card_evidence(id,card_id,message_id,evidence_kind) values(?,?,?,'message')")
    return {
        message(id:string,body:string,at:number,thread='desktop',scope='owner'){
            msg.run(id,scope,thread,thread==='desktop'?'desktop':'qq',id,body,at,at)
        },
        episode(id:string,body:string,start:number,end=start,thread='desktop',scope='owner',kind='conversation'){
            ep.run(id,scope,thread,kind,body,start,end,id,end)
        },
        link(card:string,message:string){link.run('evidence-'+card,card,message)}
    }
}

export const millis=(n:number)=>+n.toFixed(3)
export function percentiles(times:number[]){
    times.sort((a,b)=>a-b)
    const p=(q:number)=>millis(times[Math.ceil(times.length*q)-1]!)
    return {p50ms:p(.5),p95ms:p(.95),p99ms:p(.99)}
}

export function markdown(title:string,report:object){
    const lines=['# '+title,'','| Metric | Value |','|---|---:|']
    function visit(path:string,value:unknown){
        if(value && typeof value==='object'){
            for(const [key,v] of Object.entries(value)) visit(path?path+'.'+key:key,v)
        } else lines.push('| '+path+' | '+value+' |')
    }
    visit('',report)
    return lines.join('\n')
}
