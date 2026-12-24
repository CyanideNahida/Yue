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
import {createProvider,reasoningLimit,truncatedReasoning,type StreamEvents} from '../src/gateway/client.js'

import {id,setup,type Call,send,read,harness} from './qq-harness.js'
test('R01 101 messages rearm only the unprocessed page, even after acknowledgement',t=>{
    const {social:s,push,advance,room}=setup(t)
    for(let i=0;i<101;i++) push()
    advance()
    const first=s.take()!
    assert.equal(first.batch.length,100)
    assert.equal(first.partial,true)
    s.mark(id,100)
    s.finish(id,true,'message',1,false,first.readThroughSeq)
    assert.ok(room().due)
    advance()
    assert.deepEqual(s.take()?.batch.map(m=>m.seq),[101])
    s.finish(id,false,'message')
    assert.equal(room().due,0)
    assert.equal(room().covered,101)
    assert.equal(room().read,100)
})

test('R01/R07 early wait arrival stays actionable and does not complete observation',async t=>{
    const {social:s,push,advance,room}=setup(t)
    push();advance();s.take()
    const wait=s.wait(id,{timeoutMs:90000,quietMs:0},new AbortController().signal)
    push();advance(4000)
    const result=await wait
    assert.equal(result.newMessages.length,1)
    assert.equal(result.readThroughSeq,2)
    assert.equal(result.quiet,true)
    assert.equal(result.remainingObservationMs,86000)
    assert.equal(result.observationCompleted,false)
    assert.equal(result.canSleepNow,false)
    s.finish(id,false,'message')
    assert.ok(room().due)
    advance()
    assert.deepEqual(s.take()?.batch.map(m=>m.seq),[2])
})

test('R03 interrupted active input survives reload, shadow arrivals and replays stay excluded',t=>{
    const {db,social:s,clock,push,advance}=setup(t)
    push('active');advance();s.take()
    push('shadow',false)
    const next=new Reserved2(db,1,clock)
    assert.equal(next.receive(id,{msgId:'2',sourceKey:'2',speaker:'1',text:'shadow',at:false,poke:false},true),undefined)
    advance()
    assert.deepEqual(next.take()?.batch.map(m=>m.text),['active'])
    next.discard()
    assert.equal(new Reserved2(db,1,clock).state(id).unread,0)
})

test('R07 autonomous sends, diary and empty mark are exempt until the owner replies',t=>{
    const {social:s,push,advance}=setup(t)
    push();advance();s.take();s.finish(id,true,'message',1)
    advance(7200000)
    for(const reason of ['proactiveCheck','timeout','diaryCheck:owner']){
        s.begin(id,reason)
        s.sent(id,'你好')
        s.configure(id,{mode:'diving'})
        s.mark(id)
    }
    s.begin(id,'timeout')
    push()
    s.sent(id,'在呢')
    assert.throws(()=>s.configure(id,{mode:'diving'}),/PRE_SLEEP_WAIT/)
    advance(89999)
    assert.equal(s.remaining(id),1)
    advance();s.configure(id,{mode:'diving'})
})

test('R08 ordinary mid-sentence verbs do not end conversations',t=>{
    const {social:s,push}=setup(t)
    for(const text of ['下了雨','走了两步','电影结束了','忙了一天','晚安是什么意思','1886']){
        push(text)
        assert.equal(s.remaining(id),90000,text)
    }
    for(const text of ['晚安！','拜拜','再见','明天见','先睡了','我睡了','不聊了','先这样','88','886','我去忙了','先走了']){
        push(text)
        assert.equal(s.remaining(id),0,text)
    }
})

async function untilWaiting(manager:Manager,run:Promise<void>){
    for(let i=0;i<100;i++){
        if(manager['running'].get(id)?.waiting) return
        await Promise.race([run,new Promise(resolve=>setImmediate(resolve))])
    }
    assert.fail('wait tool never became active')
}
test('R02 partial delivery then arrival and failure only requeues the newer message',async t=>{
    const h=harness(t)
    h.respond(()=>{
        if(h.writes.length===1){h.receive('后来');return '123'}
        throw new Rejected()
    })
    await h.run(step=>step?[]:[send(),send('还有呢')])
    assert.equal(h.round().delivered,1)
    assert.equal(h.room().covered,1)
    h.advance()
    assert.deepEqual(h.social.take()?.batch.map(m=>m.text),['后来'])
})

test('R04/R05 invalid valid invalid valid recovers, duplicate is skipped',async t=>{
    const h=harness(t)
    const invalid:Call=['qq_social_state',{sessionToken:'wrong'}]
    await h.run(i=>[[invalid],[read],[invalid],[send(),send()]][i]??[])
    assert.equal(h.writes.length,1)
    assert.deepEqual(h.round().steps.map(s=>s.status),['failed','done','failed','done','skipped'])
    assert.deepEqual(h.results().at(-1),{ok:false,skipped:true,reason:'DUPLICATE_SUPPRESSED',doNotRepeat:true})
})

test('R04 repeated session mismatch stops outbound delivery',async t=>{
    const h=harness(t)
    await h.run(i=>i<3?[['qq_send_message',{sessionToken:'bad',text:'测试'}]]:i===3?[send()]:[])
    assert.equal(h.writes.length,0)
    assert.equal(h.provider.calls.length,2)
    assert.equal(h.results().at(-1).reason,'SESSION_MISMATCH')
})

test('R05/R16 unknown receipt freezes later sends even after reads and restart',async t=>{
    const h=harness(t)
    h.respond(()=>{throw Error('lost')})
    await h.run(i=>i===0?[send()]:i===1?[read]:i===2?[send('还在吗')]:[])
    assert.equal(h.writes.length,1)
    assert.deepEqual(h.round().steps.map(s=>s.status),['uncertain','done','failed'])
    assert.deepEqual(h.results()[0],{ok:false,state:'unknown',doNotRepeat:true})
    assert.equal(h.provider.calls.length,3)
    assert.match(one(h.db,"select body from messages where role='tool' order by seq desc limit 1").body,/DELIVERY_BLOCKED/)
    h.advance(60000)
    assert.equal(new Reserved2(h.db,1,h.clock).take(),undefined)
})

test('R09/R10 atomic diagnostics distinguish bad calls without exposing credentials',async t=>{
    const h=harness(t)
    await h.run(i=>i?[]:[send(),['qq_social_state',{sessionToken:undefined}],['qq_social_state',{sessionToken:'sentinel-secret'}],
        ['qq_social_state',{extra:true}],['qq_social_state',{key:'wrong'}],['qq_poke',{userId:'99'}],['qq_missing'],['qq_reply',{msgId:'999',text:'嗯'}]])
    assert.equal(h.writes.length,0)
    const results=h.results()
    assert.deepEqual(results.map(x=>x.reason),['BATCH_REJECTED','BATCH_REJECTED','SESSION_MISMATCH','UNEXPECTED_FIELD','WRONG_SESSION_KEY','TARGET_MISMATCH','TOOL_UNAVAILABLE','REPLY_NOT_VISIBLE'])
    assert.ok(results.every(x=>x.ok===false&&x.rule==='V2-04'))
    assert.ok(results.slice(2).every(x=>typeof x.retryable==='boolean'))
    assert.equal(h.round().steps[0]!.status,'skipped')
    assert.equal(h.round().steps[1]!.status,'skipped')
    assert.ok(h.round().steps.slice(2).every(x=>x.status==='failed'))
    assert.doesNotMatch(JSON.stringify([results,h.saved()]),/sentinel-secret/)
})

test('R06 16:50 proactive wait takes direct ownership of owner reply and covers it on send',async t=>{
    const h=harness(t)
    const run=h.run(i=>i===0?[send('在吗')]:i===1?[['qq_wait_for_messages',{timeoutMs:90000,quietMs:0}]]:i===2?[send('那就好')]:[],'proactiveCheck')
    await untilWaiting(h.manager,run)
    h.receive('我在呢')
    const snapshot=h.saved()
    h.advance(4000)
    await run
    assert.equal(snapshot[0]?.round?.incoming,'我在呢')
    assert.equal(h.events.some(e=>e.kind==='waiting'),false)
    assert.equal(h.round().incomingCount,1)
    assert.equal(h.round().delivered,2)
    assert.equal(h.room().covered,1)
    assert.equal(h.room().due,0)
    assert.equal(h.social.remaining(id),90000)
})

test('R06 thinking arrivals transfer incrementally, in place before turn completion',async t=>{
    const h=harness(t)
    const snapshots:Activity[][]=[]
    await h.run(i=>{
        if(!i){h.receive('第二条');h.receive('第三条')}
        snapshots.push(h.saved())
        return i<2?[['qq_get_unread_messages',{limit:1,afterSeq:i+1}]]:[]
    })
    assert.deepEqual(snapshots[0]![1]?.round?.pendingSeqs,[2,3])
    assert.deepEqual(snapshots[1]![1]?.round?.pendingSeqs,[3])
    assert.equal(snapshots[1]![1]!.round?.incoming,'第三条')
    assert.equal(snapshots[2]!.length,1)
    assert.equal(snapshots[2]![0]!.round?.incomingCount,3)
    assert.equal(new Set(snapshots.map(s=>s[0]?.id)).size,1)
    assert.equal(new Set(snapshots.map(s=>s[0]?.round?.id)).size,1)
    assert.ok(h.room().due)
})

test('R03/R11 pause and close checkpoint interrupted rounds without scheduling shadow input',async t=>{
    const h=harness(t)
    const run=h.run(i=>i?[]:[['qq_wait_for_messages',{timeoutMs:90000}]])
    await untilWaiting(h.manager,run)
    const aborted=assert.rejects(run)
    await h.manager.setMode('shadow')
    await aborted
    h.receive('暂停时来信')
    assert.equal(h.manager.paused,true)
    assert.equal((await h.manager.setMode('active',true)).mode,'shadow')
    await h.manager.close()
    const reload=new Manager(h.db,qqDefaults,()=>({provider:h.provider}),()=>'')
    assert.equal(reload.paused,true)
    await reload.close()
    assert.equal(h.saved()[0]?.kind,'interrupted')
    assert.equal(h.saved()[0]?.round?.steps[0]?.status,'failed')
    assert.equal(h.writes.length,0)
    h.advance()
    assert.deepEqual(new Reserved2(h.db,1,h.clock).take()?.batch.map(m=>m.text),['来信'])
})

test('R11 close checkpoints immediately and startup repairs counts from confirmed receipts',async t=>{
    const h=harness(t)
    const run=h.run(i=>i===0?[send()]:i===1?[['qq_wait_for_messages',{timeoutMs:90000}]]:[])
    await untilWaiting(h.manager,run)
    const aborted=assert.rejects(run)
    const closing=h.manager.close()
    const saved=h.saved()
    assert.equal(saved[0]?.kind,'interrupted')
    assert.equal(saved[0]?.round?.delivered,1)
    await Promise.all([closing,aborted])
    saved[0]!.round!.delivered=99
    saved[0]!.round!.draft='stale'
    h.db.prepare("update kv set value_json=? where key=?").run(JSON.stringify(saved),'activity.'+id)
    const reload=new Manager(h.db,qqDefaults,()=>({provider:h.provider}),()=>'')
    assert.equal(h.saved()[0]?.round?.delivered,1)
    assert.equal(h.saved()[0]?.round?.draft,undefined)
    assert.equal(reload.status().rooms[0]?.unread,0)
    await reload.close()
})

test('R12 concurrent checkpoints omit volatile draft, private diary wipes live thought',async t=>{
    const h=harness(t)
    let during=''
    await h.run(i=>{
        if(i) return []
        h.stream()?.onReasoning?.('秘密草稿')
        h.manager.maintenanceNote('检查')
        during=JSON.stringify(h.saved())
        return [['diary_write',{book:'self',body:'私人内容'}]]
    })
    assert.doesNotMatch(during+JSON.stringify([h.live(),h.saved()]),/秘密草稿|敏感思考|私人内容|draft/)
    assert.equal(h.round().steps[0]?.status,'failed')
})

test('R12 non-stream JSON reasoning has the same bounded prefix and marker as SSE',async()=>{
    const provider=createProvider({provider:'deepseek'},async()=>Response.json({choices:[{message:{content:'ok',reasoning_content:'a'.repeat(50000)}}]}))
    const result=await provider.complete({messages:[],session:'x',requestId:'y',purpose:'chat',step:0})
    assert.equal(result.reasoning_content,'a'.repeat(reasoningLimit)+truncatedReasoning)
})

test('R16 nonthrowing outbox failure rearms 5/10/20 seconds then stops across restart',async t=>{
    const h=harness(t)
    h.respond(()=>{throw new Rejected()})
    await h.run(i=>i?[]:[send()])
    for(const ms of [5000,10000,20000]){
        assert.equal(h.room().due-h.clock(),ms)
        h.advance(ms)
        const job=h.social.take()!
        await h.manager['turn'](id,job.batch,0,'message',job,h.clock())
    }
    assert.equal(h.writes.length,4)
    assert.equal(h.room().due,0)
    h.advance(120000)
    assert.equal(new Reserved2(h.db,1,h.clock).take(),undefined)
})

test('R02/R03 crash between delivery and queue checkpoints only resumes newer input',async t=>{
    const h=harness(t)
    let stale=''
    await h.run(i=>{
        if(i===0){
            h.receive('合并的消息')
            stale=JSON.stringify({[id]:h.room()})
            return [['qq_get_unread_messages']]
        }
        return i===1?[send()]:[]
    })
    assert.equal(h.room().covered,2)
    h.db.prepare("update kv set value_json=? where key='qq.social_v2'").run(stale)
    const reload=new Reserved2(h.db,1,h.clock)
    assert.equal(reload.state(id).unread,0)
    reload.receive(id,{msgId:'3',sourceKey:'3',speaker:'1',text:'新消息',at:false,poke:false},true)
    h.advance()
    assert.deepEqual(reload.take()?.batch.map(m=>m.seq),[3])
})

test('R06 pending while thinking transfers through wait before the next model step',async t=>{
    const h=harness(t)
    let after:Activity[]=[]
    await h.run(i=>{
        if(!i){
            h.receive('补充')
            h.advance(5000)
            return [['qq_wait_for_messages',{timeoutMs:90000,quietMs:0}]]
        }
        if(i===1){after=h.saved();return [send()]}
        return []
    })
    assert.equal(after.length,1)
    assert.equal(after[0]?.round?.incomingCount,2)
    assert.equal(after[0]?.kind,'round')
    assert.equal(h.room().covered,2)
})

test('R09 malformed wait arguments reject the entire batch before dispatch',async t=>{
    const h=harness(t)
    await h.run(i=>i?[]:[send(),['qq_wait_for_messages',{timeoutMs:1}]])
    assert.equal(h.writes.length,0)
    assert.deepEqual(h.results().map(x=>x.reason),['BATCH_REJECTED','INVALID_ARGUMENTS'])
})

test('R16 deliberate silence completes only the initial batch and has no retry',async t=>{
    const h=harness(t)
    await h.run(()=>[])
    assert.equal(h.room().covered,1)
    assert.equal(h.room().due,0)
    assert.equal(h.room().retries,0)
    assert.equal(h.writes.length,0)
})

