import {transaction} from '../db/transaction.js'
import {hash,stableId} from '../domain/identity.js'
import {one,rows,type YueDatabase,type Row} from '../domain/types.js'

export function validReceipt(id:unknown){
    return typeof id==='number'?Number.isSafeInteger(id)&&id!==0:typeof id==='string'&&/^-?[1-9]\d*$/.test(id)
}
export type Sender=(payload:Row)=>Promise<string|void>
export class Rejected extends Error {}
export function recoverInflightDeliveries(db:YueDatabase){
    return db.prepare("update deliveries set state='unknown',error_code='INTERRUPTED',updated_at=? where state='sending'").run(Date.now()).changes
}
export function listDeliveries(db:YueDatabase,{channel='',limit=100}={}){
    return rows(db,"select * from deliveries where (?='' or channel=?) order by created_at desc,rowid desc limit ?",channel,channel,Number.isSafeInteger(limit)?Math.max(1,Math.min(limit,500)):100)
}
async function attempt(db:YueDatabase,id:string,from:'pending'|'failed',sender:Sender){
    const read=()=>one(db,'select * from deliveries where delivery_id=?',id)
    const row=read()
    if(row.state!==from){
        if(from==='failed'||!row.state) throw Error('RETRY_DENIED')
        return row
    }
    if(hash(row.payload_json)!==row.payload_hash) throw Error('INVALID_PAYLOAD')
    const payload=JSON.parse(row.payload_json)
    const through=payload.throughSeq??payload.answeredThroughSeq
    if(from==='failed'&&row.channel==='qq'&&through>0&&one(db,`
        select 1 stale from deliveries where thread_id=? and channel='qq' and state in ('confirmed','unknown','sending')
        and coalesce(json_extract(payload_json,'$.throughSeq'),json_extract(payload_json,'$.answeredThroughSeq'))>=?
        and coalesce(json_extract(payload_json,'$.fromSeq'),0)<=? limit 1`,row.thread_id,payload.fromSeq||1,through).stale)
        throw Error('RETRY_DENIED')
    const claim=db.prepare("update deliveries set state='sending',attempt_count=attempt_count+1,updated_at=? where delivery_id=? and state=? and attempt_count=?")
    if(!claim.run(Date.now(),id,from,row.attempt_count).changes) return read()
    let state='confirmed',receipt=null
    try{
        receipt=await sender(payload)??null
        if(row.channel==='qq'&&row.action!=='poke'&&!validReceipt(receipt)){receipt=null;state='unknown'}
    }
    catch(e){state=e instanceof Rejected?'failed':'unknown'}
    const now=Date.now()
    transaction(db,()=>{
        db.prepare("update deliveries set state=?,external_receipt=?,error_code=?,updated_at=?,confirmed_at=? where delivery_id=? and state='sending'")
            .run(state,receipt,state==='confirmed'?null:state==='failed'?'REJECTED':'UNCERTAIN',now,state==='confirmed'?now:null,id)
        if(state==='confirmed'&&row.action==='sticker'&&payload.stickerId){
            db.prepare(`insert into sticker_notes(sticker_id,last_used_at,use_count)
                select original,?,1 from sticker_media join stickers on id=original where short_id=? and scope=?
                on conflict(sticker_id) do update set last_used_at=excluded.last_used_at,use_count=use_count+1`)
                .run(now,payload.stickerId,row.scope)
        }
    })
    return read()
}
export function retryDelivery(db:YueDatabase,id:string,sender:Sender){return attempt(db,id,'failed',sender)}
export class DeliveryOutbox {
    constructor(private db:YueDatabase){}
    enqueue(q:{scope:string;threadId:string;turnId:string;partNo:number;action:'message'|'poke'|'sticker';payload:Row;channel?:'qq'|'desktop'}){
        const channel=q.channel??'qq',id=stableId('delivery',channel,q.threadId,q.turnId,q.partNo)
        const json=JSON.stringify(q.payload),now=Date.now()
        this.db.prepare(`insert into deliveries(delivery_id,scope,thread_id,turn_id,channel,action,part_no,payload_json,payload_hash,state,created_at,updated_at)
            values(?,?,?,?,?,?,?,?,?,'pending',?,?) on conflict do nothing`).run(id,q.scope,q.threadId,q.turnId,channel,q.action,q.partNo,json,hash(json),now,now)
        const r=one(this.db,'select * from deliveries where delivery_id=?',id)
        if(r.payload_hash!==hash(json)||r.action!==q.action||r.scope!==q.scope) throw Error('DELIVERY_CONFLICT')
        return id
    }
    send(id:string,sender:Sender){return attempt(this.db,id,'pending',sender)}
}
