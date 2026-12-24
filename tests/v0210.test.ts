import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {openDatabase} from '../src/db/open.js'
import {migrate} from '../src/db/migrate.js'
import {one,type Row} from '../src/domain/types.js'
import {Manager} from '../src/adapters/snowluma/manager.js'
import {Reserved2} from '../src/adapters/snowluma/reserved2.js'
import {qqDefaults} from '../src/desktop/config.js'
import {DeliveryOutbox,Rejected,retryDelivery} from '../src/delivery/outbox.js'
import {MockProvider} from '../src/gateway/providers.js'
import {DesktopService} from '../src/desktop/service.js'
import {temp} from './helpers.js'

const id='qq:private:'+qqDefaults.ownerQQ
type Call=[string,Row?]
const wait:Call=['qq_wait_for_messages',{timeoutMs:90000,quietMs:0}]
function setup(t:TestContext){
    const db=openDatabase(':memory:')
    migrate(db)
    t.after(()=>db.close())
    db.exec("insert into scopes values('owner','yue','owner','owner',0)")
    let now=Date.now(),n=0,dispatches=0
    const social=new Reserved2(db,1,()=>now)
    const push=()=>social.receive(id,{msgId:String(++n),sourceKey:String(n),speaker:qqDefaults.ownerQQ,
        text:'消息'+n,at:false,poke:false},true)
    let script:()=>Call[]=()=>[]
    const provider=new MockProvider(q=>{
        if(q.step) return {content:'结束'}
        const sessionToken=q.messages.map(m=>m.content).join('\n').match(/会话令牌 ([a-f0-9-]{36})/)?.[1]
        return {content:'',tool_calls:script().map(([name,args],i)=>({id:'tool'+i,type:'function' as const,
            function:{name,arguments:JSON.stringify({sessionToken,...args})}}))}
    })
    const manager=new Manager(db,{...qqDefaults,allowPrivate:[qqDefaults.ownerQQ]},()=>({provider}),()=>'')
    let arriveDuringDispatch=false
    const dispatch=async()=>{
        if(arriveDuringDispatch){push();now+=5000}
        return String(++dispatches)
    }
    Object.assign(manager,{social,mode:'active',gate:()=>({canSend:true}),dispatch})
    const run=async(calls:Call[],show=false,duringDispatch=false)=>{
        arriveDuringDispatch=duringDispatch
        push();now++
        const job=social.take()!
        script=()=>{
            if(!duringDispatch){push();now+=5000}
            if(show) social.unread(id)
            return calls
        }
        await manager['turn'](id,job.batch,manager['epoch'],'message',job,now)
        return JSON.parse(one(db,"select value_json from kv where scope='owner' and key='qq.social_v2'").value_json)[id]
    }
    const results=()=>provider.calls.at(-1)!.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content))
    return {db,manager,social,run,results,dispatch,count:()=>dispatches}
}

test('0210 implicit mark after wait stops at the inference boundary',async t=>{
    const h=setup(t)
    const room=await h.run([wait,['qq_mark_read']])
    assert.equal(h.results()[0].messages[0].seq,2)
    assert.equal(h.results()[1].throughSeq,1)
    assert.equal(room.covered,1)
    assert.equal(room.read,1)
    assert.deepEqual(room.queue.map((m:Row)=>m.seq),[2])
    assert.ok(room.due>0)
})
for(const name of ['qq_mark_read','qq_set_wake_config']){
    test('0210 '+name+' rejects explicit overreach even when shown advanced',async t=>{
        const h=setup(t)
        const room=await h.run([wait,[name,{throughSeq:2}]],true)
        assert.equal(h.results()[0].reason,'BATCH_REJECTED')
        assert.equal(h.results()[1].reason,'READ_GAP')
        assert.equal(room.queue[0].seq,2)
    })
}
test('0210 blocked send preserves wake for later arrival',async t=>{
    const h=setup(t)
    const room=await h.run([['qq_send_message',{sessionToken:'bad',text:'你好'}]])
    assert.equal(h.count(),0)
    assert.equal(room.queue.length,2)
    assert.ok(room.due>0)
    assert.equal(h.social.take()?.batch.at(-1)?.seq,2)
})
test('0210 confirmed prefix blocks overlapping replay but leaves suffix eligible',async t=>{
    const h=setup(t)
    await h.run([['qq_send_message',{text:'收到啦'}]],false,true)
    const payload=JSON.parse(one(h.db,'select payload_json from deliveries').payload_json)
    assert.deepEqual([payload.fromSeq,payload.throughSeq],[1,1])
    const box=new DeliveryOutbox(h.db)
    for(const fromSeq of [1,undefined]){
        const key=box.enqueue({scope:'owner',threadId:id,turnId:'retry'+fromSeq,partNo:0,action:'message',
            payload:{id,text:'旧回复',fromSeq,throughSeq:2}})
        await box.send(key,async()=>{throw new Rejected()})
        await assert.rejects(retryDelivery(h.db,key,h.dispatch),/RETRY_DENIED/)
        await assert.rejects(h.manager.retry(key),/RETRY_DENIED/)
    }
    assert.ok(h.social.resolved(id,1))
    assert.equal(h.count(),1)
    assert.deepEqual(h.social.take()?.batch.map(m=>m.seq),[2])
})
test('0210 zero-hit QQ search folds only the newest 1000 rows per direction',t=>{
    t.after(()=>s.close())
    const s=new DesktopService({dataDir:temp(t),smoke:true})

    const db=s['db']
    db.prepare("insert or ignore into threads values(?,'owner','qq',?,0)").run(id,id)
    db.prepare(`with recursive nums(n) as (values(1) union all select n+1 from nums where n<10000)
        insert into qq_incoming select ?,n,'incoming-'||n,n from nums`).run(id)
    db.prepare(`insert into deliveries(delivery_id,scope,thread_id,turn_id,channel,action,part_no,payload_json,
        payload_hash,state,created_at,updated_at,confirmed_at)
        select identity,'owner',thread_id,identity,'qq','message',0,json_object('text','outgoing-'||identity),
        'fixture','confirmed',occurred_at,occurred_at,occurred_at from qq_incoming where thread_id=?`).run(id)
    let incoming=0,outgoing=0
    db.function('lower',value=>{
        const text=String(value)
        if(text.startsWith('incoming-')) incoming++
        if(text.startsWith('outgoing-')) outgoing++
        return text.toLowerCase()
    })
    const search=(text:string)=>s.searchMemory({channel:'qq',text,mode:'current',limit:10})
    const start=performance.now()
    assert.deepEqual(search('absent'),[])
    assert.ok(performance.now()-start<2000)
    assert.deepEqual([incoming,outgoing],[1000,1000])
    assert.ok(search('OUTGOING-10000').some(hit=>hit.body==='outgoing-10000'))
    assert.ok(search('incoming-10000').some(hit=>hit.body==='incoming-10000'))
})
