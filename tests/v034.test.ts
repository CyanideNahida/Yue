import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {harness,setup,id,send} from './qq-harness.js'
import {temp} from './helpers.js'
import {one,rows} from '../src/domain/types.js'
import {day,shanghai} from '../src/domain/time.js'
import {GatewayError} from '../src/gateway/client.js'
import {MockProvider} from '../src/gateway/providers.js'
import {runWeeklyDistill,weeklyKey} from '../src/reflection/weekly.js'
import {scheduleMaintenance} from '../src/reflection/maintenance.js'
import {Reserved2,batchDelay,activeQuota} from '../src/adapters/snowluma/reserved2.js'
import {qqDefaults} from '../src/desktop/config.js'
import {changelog} from '../src/desktop/changelog.js'
import {runChatTurn} from '../src/core/chat.js'
import {requestTokens} from '../src/context/budget.js'
import {active,publish} from '../src/context/builder.js'
import {executionCode,inspectExecution} from '../src/ops/execution-archive.js'
import {assessQueryIntent} from '../src/memory/query-intent.js'
import {addEpisode} from '../src/core/tools.js'

const sun=shanghai('2026-12-20'),minute=60000
const q={principalId:'owner',target:'qq-reserved2' as const,threadId:id,asOf:sun+22*3600000}
function fixture(t:TestContext){
    const {db}=setup(t)
    db.prepare("insert into threads values(?,'owner','qq',?,0)").run(id,id)
    for(let i=0;i<10;i++) db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values(?,'owner',?,'qq','user',?,?,?,?)")
        .run('m'+i,id,'m'+i,'周末画水彩'+i,sun+i,sun+i)
    return db
}
test('034 周主题证据置换、重新分组、丢锁和独立超时',async t=>{
    const db=fixture(t)
    const cards=Array.from({length:5},(_,i)=>({topic:'主题'+i,sourceMessageIds:['m'+i,'m'+(i+5)]}))
    const provider=new MockProvider(()=>({content:JSON.stringify({cards,handoff:'画水彩'})}))
    cards[1]!.sourceMessageIds=['m5','m0']
    await assert.rejects(runWeeklyDistill(db,{...q,provider}),/DUPLICATE_WEEKLY/)
    assert.equal(one(db,'select count(*) n from memory_cards').n,0)
    cards[1]!.sourceMessageIds=['m6','m1']
    const ids=await runWeeklyDistill(db,{...q,provider})
    assert.equal(provider.calls[0]?.timeoutMs,150000)
    assert.equal(new Set(ids).size,5)
    cards.forEach((c,i)=>c.sourceMessageIds=['m'+i])
    for(const extra of [false,true]){
        db.exec("delete from kv where key glob 'weekly.*'")
        if(extra) db.exec("delete from kv where key glob 'weekBatch.*'")
        assert.deepEqual(await runWeeklyDistill(db,{...q,provider}),[])
        assert.deepEqual(new Set(JSON.parse(one(db,'select value_json from kv where key=?',weeklyKey(id,q.asOf)).value_json)),new Set(ids))
        assert.equal(one(db,'select count(*) n from memory_cards').n,5)
    }
    assert.equal(provider.calls.length,2)
})
test('034 预约另算，零送达冷却，上午下午晚上分别放行',t=>{
    const {db,room}=setup(t)
    let now=sun+8*3600000
    const s=new Reserved2(db,1,()=>now,()=>0)
    const c={...qqDefaults,allowPrivate:[qqDefaults.ownerQQ],enabled:true,minGapMs:10*minute,checkIntervalMinMs:minute,checkIntervalMaxMs:minute}
    assert.equal(c.maxPerDay,6)
    assert.deepEqual([4,6,8].map(n=>[12,13,18].map(h=>activeQuota(n,h))),[[2,3,4],[3,5,6],[4,7,8]])
    const tick=(m:number)=>{now+=m*minute;return s.scheduled(c,true,false,()=>{})?.reason}
    s.configure(id,{sleepMs:minute})
    assert.equal(tick(1),'timeout')
    s.finish(id,true,'timeout',1)
    assert.equal(room().count,0)
    tick(1)
    const reason=tick(10)!
    assert.ok(room().proactiveReserved)
    s.finish(id,false,reason,0,true)
    assert.equal(room().count,0)
    assert.equal(room().proactiveReserved,false)
    assert.equal(tick(24),undefined)
    const sendAt=(m:number)=>{
        const r=tick(m)!
        assert.match(r,/proactiveCheck/)
        s.finish(id,true,r,2,false,0,1)
    }
    sendAt(1);sendAt(10);sendAt(10)
    assert.equal(tick(10),undefined)
    now=sun+13*3600000
    sendAt(0);sendAt(10)
    assert.equal(tick(10),undefined)
    now=sun+18*3600000
    sendAt(0)
    assert.equal(room().count,6)
    assert.equal(tick(20),undefined)
})
test('034 措辞能改两次，第三次停发，敏感信息立即停止',async t=>{
    const h=harness(t)
    await h.run(i=>i<2?[send('记住了')]:i===2?[send()]:[])
    assert.equal(h.writes.length,1)
    assert.match(h.results()[0].hint,/换个/)
    for(const [text,count] of [['记住了',3],['记住 sk-secret123456',1]] as const){
        const b=harness(t)
        await b.run(i=>i<count?[send(text)]:[['qq_wait_for_messages',{timeoutMs:90000}]])
        assert.equal(b.provider.calls.length,count)
        assert.equal(b.writes.length,0)
        assert.equal(b.social.take()?.batch.length,1)
    }
})
test('034 空批次已读、精简提示、表情查询复用和空转停止',async t=>{
    const h=harness(t)
    await h.run(i=>i?[]:[['qq_mark_read'],['qq_get_prompt'],...['开心','开心','难过','意外','委屈','生气'].map(query=>['qq_list_stickers',{query}] as [string,{query:string}])],'proactiveCheck')
    const [mark,prompt,a,b,,,,last]=h.results()
    assert.deepEqual(mark,{ok:true,throughSeq:0,note:'当前无未读消息'})
    assert.ok(JSON.stringify(prompt).length<500)
    assert.deepEqual(a,b)
    assert.equal(last.reason,'STICKER_PAGE_LIMIT')
    assert.equal(one(h.db,'select gate from recall_traces').gate,'empty_query')
    const loop=harness(t)
    await loop.run(()=>[['qq_mark_read']],'proactiveCheck')
    assert.equal(loop.provider.calls.length,3)
})
test('034 启动只补昨天，日记保留实际提交时间',async t=>{
    const db=fixture(t)
    db.prepare("insert into kv values('owner',?,'true',1,?)").run(weeklyKey(id,sun),sun)
    let now=sun+day+3600000
    for(const kind of ['diary','private_diary']) addEpisode(db,'owner',null,kind,'日记',sun+day-1)
    assert.equal(one(db,'select count(*) n from episodes where committed_at is not null').n,2)
    const provider=new MockProvider(()=>({content:'{"facts":[]}'}))
    const job=scheduleMaintenance(db,()=>({enabled:true,ownerQQ:qqDefaults.ownerQQ,models:()=>({...q,provider})}),fn=>fn(),()=>now)
    t.after(()=>job.close())
    await new Promise<void>(resolve=>setImmediate(resolve))
    now+=90000
    await job.tick();job.reset();await job.tick()
    assert.equal(provider.calls.length,1)
    assert.deepEqual(rows(db,"select key from kv where key like 'reflection.%'").map(x=>x.key),['reflection.'+id+'.2026-12-20'])
    assert.equal(one(db,'select count(*) n from deliveries').n,0)
})
test('034 长 QQ 历史纳入校准，近况更新单独归因',async t=>{
    const db=fixture(t)
    const provider=new MockProvider(r=>({content:'蓝色'.repeat(8000),usage:{prompt_tokens:requestTokens(r.messages,r.tools,'mock')}}))
    const run=()=>runChatTurn(db,{...q,provider,message:'[]'})
    const a=await run(),b=await run()
    assert.equal(a.prefixHash,b.prefixHash)
    assert.ok(one(db,'select max(prefix_tokens) n from prefix_samples').n>15000)
    assert.equal(provider.calls[0]?.timeoutMs,undefined)
    publish(db,{...q,model:'mock'},active(db,q),0,'周末画画')
    await run()
    assert.equal(one(db,'select change_reason from cache_events order by rowid desc limit 1').change_reason,'近况交接更新')
})
test('034 错误码白名单与分段耗时',async t=>{
    const input=['V2-02','V2-03','INVALID_ARGUMENTS','READ_GAP','PRE_SLEEP_WAIT 剩余 65000 ms','DELIVERY_BLOCKED','BATCH_REJECTED','NEW_MESSAGES_ARRIVED','秘密']
    assert.deepEqual(input.map(executionCode),['V2_02_FORBIDDEN','V2_03_UNSAFE','V2_04_INVALID_ARGUMENTS','READ_GAP','PRE_SLEEP_WAIT','DELIVERY_BLOCKED','BATCH_REJECTED','NEW_MESSAGES_ARRIVED',''])
    const db=fixture(t),dataDir=temp(t)
    t.mock.timers.enable({apis:['Date'],now:sun})
    const provider=new MockProvider(r=>{
        t.mock.timers.tick(20000)
        return r.step?{content:'好'}:{content:'',tool_calls:[{id:'a',type:'function',function:{name:'qq_mark_read',arguments:'{}'}}]}
    })
    await runChatTurn(db,{...q,provider,dataDir,message:'[]',social:{tools:[],execute:async()=>{t.mock.timers.tick(8);return {ok:false,reason:'READ_GAP'}}}})
    assert.deepEqual(inspectExecution(dataDir,id).map(x=>[x.durationMs,x.code]),[[20000,''],[8,'READ_GAP'],[20000,'']])
})
test('034 智能等待封顶，晚安语气收尾与新问题',t=>{
    const {db}=setup(t)
    let now=sun,n=0
    const s=new Reserved2(db,20000,()=>now)
    const push=(text:string)=>s.receive(id,{msgId:String(++n),sourceKey:String(n),speaker:qqDefaults.ownerQQ,text,at:false,poke:false},true)!
    assert.equal(push('早安').due,now+10000)
    assert.equal(batchDelay('今天去山上看花了',1),14000)
    assert.equal(batchDelay('那个',1),13000)
    now+=9000;assert.equal(push('今天').due,now+15000)
    now+=13000;assert.equal(push('开心').due,sun+35000)
    push('晚安');push('嗯嗯～')
    assert.equal(s.remaining(id),0)
    s.configure(id,{sleepMs:minute})
    push('明天去哪？')
    assert.equal(s.remaining(id),90000)
    for(const text of ['玥玥早安呀','拜拜啦','嗯嗯']) assert.equal(assessQueryIntent(db,'owner',text).gate,'query_gate')
})
test('034 等待时增量回忆，冻结后马上交接第二条',async t=>{
    const h=harness(t)
    const run=h.run(i=>i===0?[send()]:i===1?[['qq_wait_for_messages',{quietMs:0,timeoutMs:90000}]]:i===2?[send('sk-test123456')]:[])
    for(let i=0;i<100&&!h.manager['running'].get(id)?.waiting;i++) await new Promise(resolve=>setImmediate(resolve))
    addEpisode(h.db,'owner',id,'conversation','还记得上次画水彩吗？那天画了蓝鸢尾。',sun)
    h.receive('还记得上次画水彩吗')
    await run
    assert.equal(h.writes.length,1)
    assert.equal(h.provider.calls.length,3)
    assert.equal(one(h.db,'select count(*) n from recall_traces').n,2)
    assert.match(h.provider.calls[2]!.messages.at(-1)!.content,/蓝鸢尾/)
    assert.equal(h.social.take()?.batch[0]?.seq,2)
    assert.deepEqual(h.provider.calls[0]?.messages[0],h.provider.calls[2]?.messages[0])
})
test('034 主动最多八步，冻结后没有空等',async t=>{
    const h=harness(t)
    await h.run(i=>[send('第'+i+'条')],'proactiveCheck')
    assert.equal(h.provider.calls.length,8)
    assert.equal(h.writes.length,8)
    const b=harness(t)
    await b.run(i=>i===0?[send('sk-secret123456')]:[send()],'proactiveCheck')
    assert.equal(b.provider.calls.length,2)
    assert.equal(b.writes.length,0)
})
test('034 周任务失败只记耗时与固定错误码',async t=>{
    const db=fixture(t)
    let now=q.asOf-1
    const provider=new MockProvider(()=>{throw new GatewayError('TIMEOUT')})
    const job=scheduleMaintenance(db,()=>({enabled:true,ownerQQ:qqDefaults.ownerQQ,models:()=>({...q,provider})}),fn=>fn(),()=>now)
    t.after(()=>job.close())
    now++
    await job.tick()
    const meta=JSON.parse(one(db,'select value_json from kv where key=?','maintenance.week.'+id).value_json)
    assert.equal(meta.code,'TIMEOUT')
    assert.ok(meta.durationMs>=0)
    assert.deepEqual(Object.keys(meta).sort(),['attempt','code','durationMs'])
})
test('034 双包版本和陪伴方式',()=>{
    assert.ok(changelog.some(c=>c.version==='0.3.4'))
    assert.equal(JSON.parse(readFileSync('package.json','utf8')).version,changelog[0]?.version)
    assert.match(readFileSync('src/desktop/renderer/index.html','utf8'),/每天最多主动找你/)
})
