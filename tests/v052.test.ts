import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {memory,temp,q} from './helpers.js'
import {setup,id} from './qq-harness.js'
import {one,type YueDatabase} from '../src/domain/types.js'
import {day,shanghai} from '../src/domain/time.js'
import {openDatabase} from '../src/db/open.js'
import {compact,compactErrorCode,recoverCompressionJobs} from '../src/compression/compact.js'
import {runChatTurn} from '../src/core/chat.js'
import {DesktopService} from '../src/desktop/service.js'
import {qqDefaults} from '../src/desktop/config.js'
import {Manager} from '../src/adapters/snowluma/manager.js'
import {MockProvider,type Request} from '../src/gateway/providers.js'
import {GatewayError} from '../src/gateway/client.js'
import {scheduleDailyReflection} from '../src/reflection/daily.js'
import {scheduleMaintenance,catchUpDiary,missingBooks} from '../src/reflection/maintenance.js'
import {runWeeklyDistill,weeklyKey} from '../src/reflection/weekly.js'

async function history(t:TestContext){
    const db=memory(t),input={...q(''),target:'desktop' as const,provider:new MockProvider(),message:'喝茶',backupDir:temp(t),config:{keepRecentTurns:1}}
    await runChatTurn(db,input)
    await runChatTurn(db,input)
    return {db,input}
}
function orphan(db:YueDatabase,thread:string,state:string){
    db.prepare('insert into compression_jobs(id,thread_id,base_revision,through_seq,state,created_at) values(?,?,1,2,?,1)').run(state,thread,state)
}
test('052 interrupted phases release lock, retry once and restore a clean backup',async t=>{
    const {db,input}=await history(t)
    for(const state of ['prepared','extracting','validating']){
        orphan(db,'t',state)
        assert.equal(recoverCompressionJobs(db,42),1)
        assert.equal(recoverCompressionJobs(db),0)
    }
    assert.equal(one(db,"select count(*) n from compression_jobs where state='aborted' and error_code='INTERRUPTED_RECOVERY' and finished_at=42").n,3)
    assert.equal((await compact(db,input)).changed,true)
    assert.equal((await compact(db,input)).changed,false)
    assert.equal(one(db,'select count(*) n from messages').n,4)
    assert.equal(one(db,"select count(*) n from episodes where kind='conversation'").n,1)
    const copy=openDatabase(one(db,"select backup_ref from compression_jobs where state='committed'").backup_ref,{readonly:true})
    try{
        assert.equal(one(copy,"select count(*) n from compression_jobs where state in ('prepared','extracting','validating')").n,0)
        assert.equal(one(copy,'select count(*) n from messages').n,4)
    }finally{copy.close()}
})
test('052 default 120k threshold compacts after a completed turn',async t=>{
    const {db,input}=await history(t)
    const provider=new MockProvider(()=>({content:'茶'.repeat(121000)}))
    const result=await runChatTurn(db,{...input,provider,background:new MockProvider(),autoCompact:true})
    assert.equal(result.compressionAdvice.soft,true)
    assert.equal(result.compression?.changed,true)
    assert.equal(one(db,'select count(*) n from messages').n,6)
})
test('052 DesktopService recovers before first turn',async t=>{
    const opts={dataDir:temp(t),smoke:true}
    const first=new DesktopService(opts)
    orphan(first['db'],'desktop:main','validating')
    await first.close()
    const next=new DesktopService(opts)
    try{assert.equal(one(next['db'],'select error_code from compression_jobs').error_code,'INTERRUPTED_RECOVERY')}
    finally{await next.close()}
})
test('052 diagnostics are allowlisted, bounded and cleared on commit',async t=>{
    const {db,input}=await history(t)
    const file=join(input.backupDir,'file')
    writeFileSync(file,'fixture')
    const failure=()=>one(db,"select value_json from kv where key='maintenance.failure.compression.t'").value_json
    for(const code of ['BACKUP_FAILED','COMPRESSION_TOO_LARGE','INVALID_EXTRACTION','INVALID_SUMMARY','INVALID_REVIEW','TIMEOUT','AUTH','NETWORK','UPSTREAM','RATE_LIMIT','ABORTED','COMPRESSION_FAILED','STALE_REVISION','INVALID_BOUNDARY']){
        const background=new MockProvider(r=>{
            if(code.startsWith('INVALID_')) return {content:r.step===['INVALID_EXTRACTION','INVALID_SUMMARY','INVALID_REVIEW'].indexOf(code)?'bad':'{"facts":[],"episode":"旧事","handoff":"继续"}'}
            throw new GatewayError(code==='COMPRESSION_FAILED'?'UNLISTED':code)
        })
        const opts=code==='BACKUP_FAILED'?{backupDir:file}:code==='COMPRESSION_TOO_LARGE'?{config:{...input.config,contextWindow:32769}}:
            code==='STALE_REVISION'?{baseRevision:99}:code==='INVALID_BOUNDARY'?{throughSeq:99}:{}
        await assert.rejects(compact(db,{...input,background,...opts}),{message:code})
        const diag=JSON.parse(failure())
        assert.deepEqual(Object.keys(diag).sort(),['at','code','durationMs'])
        assert.ok(diag.durationMs>=0&&diag.at>0)
        assert.equal(diag.code,code)
        assert.equal(one(db,"select error_code from compression_jobs where state='aborted' order by rowid desc limit 1").error_code,code)
        assert.equal(recoverCompressionJobs(db),0)
    }
    assert.equal(compactErrorCode(Error('AUTH sensitive')),'COMPRESSION_FAILED')
    assert.ok((await compact(db,input)).changed)
    assert.equal(failure(),undefined)
})
const sun=shanghai('2026-12-20'),qq={principalId:'owner',threadId:id,target:'qq-reserved2' as const,asOf:sun}
function fixture(t:TestContext){
    const {db}=setup(t)
    db.prepare("insert into threads values(?,'owner','qq',?,0)").run(id,id)
    return db
}
function say(db:YueDatabase,at:number,key='m'){
    db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values(?,'owner',?,'qq','user',?,?,?,?)")
        .run(key,id,key,'今天画画'+key,at,at)
}
test('052 clean QQ handoff survives post-delivery timeout',async t=>{
    const db=fixture(t)
    let sends=0
    const provider=new MockProvider(()=>({content:'',tool_calls:[{id:'c',type:'function',function:{name:'qq_send_message',arguments:'{}'}}]}))
    const background=new MockProvider(()=>{throw new GatewayError('TIMEOUT')})
    const run=()=>runChatTurn(db,{...qq,provider,background,message:'你好',backupDir:temp(t),autoCompact:true,config:{keepRecentTurns:1,softThreshold:1},
        social:{tools:[],stop:()=>true,execute:async()=>{sends++;return {ok:true}}}})
    assert.equal((await run()).compression,undefined)
    const result=await run()
    assert.equal(result.stopReason,'handoff')
    assert.equal(sends,2)
    assert.deepEqual(result.compression,{changed:false,error:'TIMEOUT'})
})
test('052 explicit activation survives transient socket loss but pause wins',async t=>{
    const db=fixture(t),c={...qqDefaults,enabled:false,autoActiveOnStart:false,legacyBridgeConfirmedStopped:true,botUin:'42',allowPrivate:[qqDefaults.ownerQQ]}
    const m=new Manager(db,c,()=>({provider:new MockProvider()}),()=>'',undefined,'',undefined,0)
    c.enabled=true
    Object.assign(m,{checkConnection:async()=>{},login:'42',wsLogin:'42',online:true,healthy:true,detected:false})
    const ws=m['ws']
    Object.assign(ws,{status:()=>({connected:true,accountOnline:true,good:true})})
    const reconnect=async()=>{
        ws['lost']()
        assert.equal(m.status().mode,'shadow')
        ws['opened']()
        m['event']({self_id:42,meta_event_type:'lifecycle'})
        m['event']({self_id:42,meta_event_type:'heartbeat',status:{online:true,good:true}})
        for(let i=0;i<10;i++) await new Promise<void>(resolve=>setImmediate(resolve))
    }
    try{
        assert.equal((await m.setMode('active')).mode,'active')
        await reconnect()
        assert.equal(m.status().mode,'active')
        await m.setMode('shadow',false)
        await reconnect()
        assert.equal(m.status().mode,'shadow')
    }finally{await m.close()}
})
function respond(r:Request){
    if(r.tools) return {content:'',tool_calls:[{id:'d',type:'function' as const,function:{name:'diary_write',arguments:'{"body":"今天画了画。"}'}}]}
    return {content:'{"facts":[]}'}
}
function binding(provider:MockProvider){
    return ()=>({enabled:true,ownerQQ:qqDefaults.ownerQQ,models:()=>({...qq,provider})})
}
test('052 continuous daytime ticks resume across Beijing midnight',async t=>{
    const db=fixture(t),provider=new MockProvider(respond)
    let now=sun+2*day+3600000
    const clock=()=>now
    const daily=scheduleDailyReflection(db,()=>({...qq,provider,threadId:'desktop',ownerQQ:qqDefaults.ownerQQ}),fn=>fn(),clock)
    const maintenance=scheduleMaintenance(db,binding(provider),fn=>fn(),clock)
    t.after(()=>{daily.close();maintenance.close()})
    now+=90000
    await daily.tick();await maintenance.tick()
    say(db,now)
    now+=day
    await daily.tick()
    assert.equal(provider.calls.length,1)
    await maintenance.tick();await daily.tick();await maintenance.tick()
    assert.deepEqual(missingBooks(db,sun+2*day),[])
    assert.equal(provider.calls.length,3)
})
test('052 three days only, skipping empty days',async t=>{
    const db=fixture(t),provider=new MockProvider(respond)
    for(const i of [0,1,3]) say(db,sun+i*day,'m'+i)
    const input={...qq,provider,asOf:sun+4*day}
    assert.equal((await catchUpDiary(db,input)).length,4)
    assert.deepEqual(await catchUpDiary(db,input),[])
    assert.deepEqual([0,1,2,3].map(i=>missingBooks(db,sun+i*day).length),[2,0,2,0])
})
test('052 patient retries recover both lanes, settings reset bypasses pending delay',async t=>{
    const db=fixture(t)
    let now=sun+3*day,offline=true
    const provider=new MockProvider(r=>{if(offline) throw new GatewayError('NETWORK');return respond(r)})
    say(db,now-1000)
    const job=scheduleMaintenance(db,binding(provider),fn=>fn(),()=>now)
    t.after(()=>job.close())
    now+=90000
    await job.tick()
    job.reset()
    await job.tick()
    assert.equal(provider.calls.length,4)
    for(const delay of [1,5,15,30,60]){
        now+=delay*60000-1
        const before:number=provider.calls.length
        await job.tick()
        assert.equal(provider.calls.length,before)
        if(delay===60) offline=false
        now++
        await job.tick()
        assert.equal(provider.calls.length,before+(offline?2:3))
    }
    assert.deepEqual(missingBooks(db,sun+2*day),[])
    assert.ok(one(db,"select 1 ok from kv where key like 'reflection.%.2026-12-22'").ok)
})
for(const sunday of [true,false]) test('052 Monday reuses Sunday batch, already done='+sunday,async t=>{
    const db=fixture(t)
    for(let i=0;i<5;i++) say(db,sun+i,'m'+i)
    const cards=Array.from({length:5},(_,i)=>({topic:'主题'+i,sourceMessageIds:['m'+i]}))
    const provider=new MockProvider(()=>({content:JSON.stringify({cards,handoff:'继续画画'})}))
    if(sunday) await runWeeklyDistill(db,{...qq,provider,asOf:sun+22*3600000})
    let pending=Promise.resolve()
    const job=scheduleMaintenance(db,binding(provider),fn=>pending=fn(),()=>sun+day+3600000)
    try{
        await pending
        await job.tick()
        assert.equal(provider.calls.length,1)
        assert.ok(one(db,'select 1 ok from kv where key=?',weeklyKey(id,sun)).ok)
        assert.equal(one(db,"select count(*) n from kv where key like 'weekBatch.%'").n,1)
        assert.equal(one(db,"select count(*) n from episodes where kind='handoff'").n,1)
    }finally{job.close()}
})
