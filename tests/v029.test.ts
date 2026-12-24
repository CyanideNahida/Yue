import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {openDatabase} from '../src/db/open.js'
import {migrate} from '../src/db/migrate.js'
import {one,type Row} from '../src/domain/types.js'
import {Manager} from '../src/adapters/snowluma/manager.js'
import {Reserved2} from '../src/adapters/snowluma/reserved2.js'
import type {Activity} from '../src/adapters/snowluma/live.js'
import {qqDefaults} from '../src/desktop/config.js'
import {Rejected} from '../src/delivery/outbox.js'
import {MockProvider,type Reply,type Request} from '../src/gateway/providers.js'
import type {StreamEvents} from '../src/gateway/client.js'

import {temp} from './helpers.js'
import {DesktopService} from '../src/desktop/service.js'
import {ownerConversation} from '../src/reflection/evidence.js'
import {runDailyReflection} from '../src/reflection/daily.js'
import {indexLive} from '../src/memory/indexer.js'
import {restoreAnchor,scrollAnchor,singleRefresh} from '../src/desktop/renderer/live-state.js'

const id='qq:private:'+qqDefaults.ownerQQ
function setup(t:TestContext){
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

type Call=[string,Row?]
const send=(text='你好呀'):Call=>['qq_send_message',{text}]
const read:Call=['qq_social_state']
function harness(t:TestContext){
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
    const receive=(text='来信')=>manager['event']({post_type:'message',user_id:qqDefaults.ownerQQ,message_id:++n,time:Math.floor(clock()/1000),raw_message:text})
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


const mark:Call=['qq_mark_read',{throughSeq:1}]
const wait:Call=['qq_wait_for_messages',{timeoutMs:90000,quietMs:0}]
test('029.01 rejected delivery after mark retains original input',async t=>{
    const h=harness(t)
    h.respond(()=>{throw new Rejected()})
    await h.run(i=>i?[]:[mark,send()])
    assert.equal(h.results()[0].throughSeq,1)
    assert.equal(h.room().due-h.clock(),5000)
    h.advance(5000)
    assert.equal(h.social.take()?.batch[0]?.text,'来信')
})
test('029.02 restart discards only provisional acknowledgements',t=>{
    const h=setup(t)
    h.push();h.advance();h.social.take()
    h.social.mark(id,1)
    assert.equal(h.room().acked,1)
    assert.throws(()=>h.social.mark(id,2),/READ_GAP/)
    const restarted=new Reserved2(h.db,1,h.clock)
    h.advance()
    assert.equal(restarted.take()?.batch[0]?.seq,1)
})
test('029.03 three rejected preflights followed by final leave unresolved input',async t=>{
    const h=harness(t)
    await h.run(i=>i<3?[['qq_send_message',{sessionToken:'bad',text:'嗨'}]]:[])
    assert.equal(h.room().queue.length,1)
    assert.equal(h.room().due,0)
    assert.match(h.live().at(-1)!.label,/受阻/)
    h.advance(90000)
    assert.equal(new Reserved2(h.db,1,h.clock).take(),undefined)
})
test('029.04 rate limit followed by final schedules bounded retry',async t=>{
    const h=harness(t)
    Object.assign(h.manager,{reserve:()=>undefined})
    await h.run(i=>i?[]:[send()])
    assert.equal(h.room().due-h.clock(),5000)
    assert.match(h.live().at(-1)!.label,/重试/)
})
test('029.05 distinct confirmed and unknown receipts',async t=>{
    const h=harness(t)
    h.respond(()=>{if(h.writes.length===1)return '123';throw Error('timeout')})
    await h.run(i=>{
        if(i===1){h.receive('第二条');return [['qq_get_unread_messages']]}
        return i===0?[send()]:i===2?[send('收到啦')]:[]
    })
    assert.deepEqual([h.room().covered,h.room().held],[1,2])
    assert.equal(h.room().queue.length,0)
})
test('029.06 same-step wait cannot extend send coverage',async t=>{
    const h=harness(t)
    await h.run(i=>{
        if(i) return []
        h.receive('第二条');h.advance(5000)
        return [wait,send()]
    })
    assert.equal(h.writes.length,0)
    assert.equal(h.results()[1].reason,'NEW_MESSAGES_ARRIVED')
    assert.equal(h.room().queue[0].seq,2)
})
test('029.07 competing manual and automatic retries dispatch once',async t=>{
    const h=harness(t)
    h.respond(()=>{throw new Rejected()})
    await h.run(i=>i?[]:[send()])
    const key=one(h.db,'select delivery_id from deliveries').delivery_id
    h.respond(()=>'123')
    h.advance(5000)
    const automatic=h.manager['tick']()
    await Promise.all([automatic,assert.rejects(h.manager.retry(key),/RETRY_DENIED/)])
    assert.equal(h.writes.length,2)
    assert.equal(h.room().due,0)
    assert.equal(h.room().covered,1)
})
function profile(t:TestContext){
    t.after(()=>s.close())
    const dataDir=temp(t)
    let s=new DesktopService({dataDir,smoke:true})
    return {s,restart:async()=>{
        await s.close()
        s=new DesktopService({dataDir,smoke:true})
        return s
    }}
}
function eligible(s:DesktopService){
    Object.assign(s['config'].qq,{enabled:true,autoActiveOnStart:true,legacyBridgeConfirmedStopped:true})
    return s['qq']['canAutoStart']()
}
test('029.08 normal exit retains automatic activation despite legacy updater flag',async t=>{
    const p=profile(t)
    p.s['db'].exec("insert into kv values('owner','qq.manualPaused','true',1,1)")
    const s=await p.restart()
    assert.ok(eligible(s))
    // Use a local ephemeral lease, with the connection checks stubbed offline.
    Object.assign(s['qq'],{leasePort:0,checkConnection:async()=>{},gate:()=>({checks:[],reasons:[],canSend:true})})
    assert.equal((await s.testSnowLuma()).mode,'active')
})
test('029.09 explicit pause persists until active is selected',async t=>{
    const p=profile(t)
    await p.s.setQqMode('shadow')
    const s=await p.restart()
    assert.equal(s['qq'].paused,true)
    await s.setQqMode('active')
    assert.ok(eligible(await p.restart()))
})
test('029.10 update suspension preserves either pause preference',async t=>{
    const p=profile(t)
    await p.s.suspendQq()
    const s=await p.restart()
    assert.ok(eligible(s))
    await s.setQqMode('shadow')
    await s.suspendQq()
    assert.equal((await p.restart())['qq'].paused,true)
})
test('029.11 changing theme alone does not bind the default owner',async t=>{
    const p=profile(t)
    await p.s.updateSettings({theme:'light'})
    const s=await p.restart()
    await s.updateQqConfig({ownerQQ:'77'})
    assert.equal(s.getSettings().qq.ownerQQ,'77')
    assert.ok(s.getQqLive().managerGeneration>1)
})
test('029.12 quoted and negated closings preserve observation and wakefulness',t=>{
    const h=setup(t)
    for(const text of ['我还不想说晚安','为什么你又说晚安','我没有说再见','现在还不能说拜拜','「晚安」','晚安吗？']){
        h.push(text)
        assert.ok(h.social.remaining(id)>0)
        assert.equal(h.social.resting(id),false)
    }
    for(const text of ['晚安','晚安啦','我先睡了','拜拜','明天见']){
        h.push(text)
        assert.equal(h.social.remaining(id),0)
    }
})
test('029.13 daily reflection and diary share deduplicated wait speech',async t=>{
    const h=harness(t)
    await h.run(i=>{
        if(!i){h.receive('补充海风');h.advance(5000);return [wait]}
        return i===1?[send()]:[]
    })
    const asOf=Date.parse('2026-12-20T23:20:00+08:00')
    const source=ownerConversation(h.db,id,0,asOf)
    assert.equal(source.filter(x=>x.body==='来信').length,1)
    assert.equal(source.filter(x=>x.body==='补充海风').length,1)
    const fact={speaker:'user',sourceMessageIds:[source.find(m=>m.body==='补充海风')!.id],body:'补充海风',category:'今天新增'}
    const provider=new MockProvider(()=>({content:JSON.stringify({facts:[fact]})}))
    await runDailyReflection(h.db,{principalId:'owner',threadId:id,target:'qq-reserved2',provider,asOf})
    assert.equal(one(h.db,"select count(*) n from card_evidence where evidence_kind='qq_speech'").n,1)
    assert.equal(JSON.stringify(provider.calls).split('补充海风').length,2)
})
test('029.14 indexed unsent final never appears in QQ or combined search',t=>{
    const {s}=profile(t),db=s['db']
    db.prepare("insert into threads values(?,'owner','qq',null,0)").run(id)
    db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at,turn_id) values('m','owner',?,'qq','assistant','m','内部独白',100,100,'turn')").run(id)
    indexLive(db,'owner','message','m')
    for(const channel of ['qq','all'] as const)
        assert.deepEqual(s.searchMemory({channel,text:'内部独白',mode:'current',limit:10}),[])
})
test('029.15 streaming reconciles each snapshot with one trailing request',async()=>{
    let active=0,peak=0,completed=0
    const refresh=singleRefresh(async()=>{
        peak=Math.max(peak,++active)
        await new Promise<void>(resolve=>setImmediate(resolve))
        active--;completed++
        if(completed<5) for(let i=0;i<100;i++) void refresh()
    })
    await refresh()
    assert.deepEqual([peak,completed],[1,5])
})
test('029.16 intermediate tool events share checkpoints',async t=>{
    const h=harness(t)
    await h.run(i=>i<8?[read]:[])
    const writes=one(h.db,"select revision from kv where key=?",'activity.'+id).revision
    assert.ok(writes<h.events.length/2)
    assert.ok(h.saved().at(-1)?.round?.metrics)
})
test('029.17 eviction restores next surviving visible bubble',()=>{
    const bubble=(id:string,top:number)=>({dataset:{bubbleId:id},getBoundingClientRect:()=>({top,bottom:top+40})})
    let bubbles=[bubble('a',90),bubble('b',130),bubble('c',170)]
    const log={scrollTop:500,clientHeight:200,getBoundingClientRect:()=>({top:100}),querySelectorAll:()=>bubbles} as unknown as HTMLElement
    const anchor=scrollAnchor(log)
    bubbles=[bubble('b',90),bubble('c',130)]
    restoreAnchor(log,anchor)
    assert.equal(log.scrollTop,460)
})
