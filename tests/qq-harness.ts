import {type TestContext} from 'node:test'
import {openDatabase} from '../src/db/open.js'
import {migrate} from '../src/db/migrate.js'
import {one,type Row} from '../src/domain/types.js'
import {Manager} from '../src/adapters/snowluma/manager.js'
import {Reserved2} from '../src/adapters/snowluma/reserved2.js'
import type {Activity} from '../src/adapters/snowluma/live.js'
import {qqDefaults} from '../src/desktop/config.js'
import {MockProvider,type Reply,type Request} from '../src/gateway/providers.js'
import {type StreamEvents} from '../src/gateway/client.js'

export const id='qq:private:'+qqDefaults.ownerQQ
export function setup(t:TestContext){
    const db=openDatabase(':memory:')
    migrate(db)
    db.exec("insert into scopes values('owner','yue','owner','owner',0)")
    t.after(()=>db.close())
    let now=Date.parse('2026-12-20T16:50:00+08:00'),n=0
    const clock=()=>now
    const social=new Reserved2(db,1,clock)
    const push=(text='你好',active=true)=>social.receive(id,{msgId:String(++n),sourceKey:String(n),speaker:qqDefaults.ownerQQ,text,at:false,poke:false},active)
    const kv=(key:string)=>JSON.parse(one(db,"select value_json from kv where scope='owner' and key=?",key).value_json)
    return {db,clock,social,push,advance:(ms=1)=>now+=ms,room:()=>kv('qq.social_v2')[id],saved:()=>kv('activity.'+id) as Activity[]}
}

export type Call=[string,Row?]
export const send=(text='你好呀'):Call=>['qq_send_message',{text}]
export const read:Call=['qq_social_state']
export function harness(t:TestContext){
    const env=setup(t)
    const {db,social,advance,clock}=env
    const events:Activity[]=[],writes:Row[]=[]
    let stream:StreamEvents|undefined,n=0
    let script:(step:number)=>Call[]=()=>[]
    let receipt=()=>String(100+writes.length)
    const provider=new MockProvider((q:Request):Reply=>{
        const sessionToken=q.messages.map(m=>m.content).join('\n').match(/会话令牌 ([a-f0-9-]{36})（参数名 sessionToken）/)?.[1]
        const calls=script(q.step)
        if(!calls.length) return {content:'结束'}
        return {content:'',reasoning_content:calls.some(([name])=>name==='diary_write')?'敏感思考':'',
            tool_calls:calls.map(([name,args],i)=>({id:'c'+q.step+'_'+i,type:'function',function:{name,
                arguments:JSON.stringify({...name.startsWith('qq_')?{sessionToken}:{},...args})}}))}
    })
    const manager=new Manager(db,{...qqDefaults,allowPrivate:[qqDefaults.ownerQQ]},(_,events)=>{stream=events;return {provider}},()=>'',undefined,'',e=>events.push(e))
    // No sockets or real QQ. Keep the real queue, chat loop, outbox and receipts.
    Object.assign(manager,{social,mode:'active',gate:()=>({canSend:manager['mode']==='active'}),
        dispatch:async(p:Row)=>{writes.push(p);return receipt()}})
    const receive=(text='来信')=>manager['event']({post_type:'message',user_id:qqDefaults.ownerQQ,message_id:++n,raw_message:text})
    const run=async(fn:typeof script,reason='message')=>{
        script=fn
        if(reason==='message'){
            receive();advance()
            const job=social.take()!
            await manager['turn'](id,job.batch,manager['epoch'],reason,job,clock())
        }else await manager['turn'](id,[],manager['epoch'],reason,{id},clock())
    }
    const live=()=>manager.getQqLive().activities
    const round=()=>live().find(e=>e.round?.turnId)!.round!
    const results=()=>provider.calls.at(-1)!.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content))
    return {...env,events,manager,receive,live,round,results,run,writes,provider,stream:()=>stream,respond:(fn:typeof receipt)=>receipt=fn}
}

