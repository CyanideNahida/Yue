import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {temp} from './helpers.js'
import {DesktopService} from '../src/desktop/service.js'
import {patchConfig,readConfig,saveConfig,qqDefaults} from '../src/desktop/config.js'
import {resetTraceNode,applySignal,headerRound,InstallState,orderedImages,reconcile,restoreAnchor,scrollAnchor,signalKey,toolGroup} from '../src/desktop/renderer/live-state.js'
import {createHash} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {Shutdown,installUpdate} from '../src/desktop/updater.js'
import {one} from '../src/domain/types.js'
import {indexLive} from '../src/memory/indexer.js'
import {record,recorder,messageIdentity,transcript,type Activity,type Round} from '../src/adapters/snowluma/live.js'
import {MockProvider} from '../src/gateway/providers.js'
import {Manager} from '../src/adapters/snowluma/manager.js'
import {Reserved2} from '../src/adapters/snowluma/reserved2.js'

const id='qq:private:'+qqDefaults.ownerQQ
function service(t:TestContext){
    t.after(()=>s.close())
    const dataDir=temp(t)
    const s=new DesktopService({dataDir,smoke:true,requireEncryption:true})
    return s
}
const message=(sourceKey:string,text='海风')=>({sourceKey,msgId:'',text,speaker:qqDefaults.ownerQQ,at:false,poke:false,receivedAt:100})
function thread(s:DesktopService){
    const db=s['db']
    db.prepare("insert into threads values(?,'owner','qq',null,0)").run(id)
    return db
}

test('R13 locked DPAPI preserves independent ciphertext across settings and media saves',async t=>{
    const codec={encrypt:(v:string)=>Buffer.from(v).toString('base64'),decrypt:(v:string)=>Buffer.from(v,'base64').toString()}
    t.after(()=>s.close())
    const dir=temp(t)
    const c=patchConfig(patchConfig(readConfig(dir),{apiKey:'first'}),{provider:'deepseek',apiKey:'second'})
    Object.assign(c.qq,{httpToken:'one',wsToken:'two'})
    saveConfig(dir,c,codec,true)
    const disk=()=>JSON.parse(readFileSync(join(dir,'config.json'),'utf8'))
    const old=disk(),s=new DesktopService({dataDir:dir,smoke:true,requireEncryption:true})
    await assert.rejects(s.updateSettings({apiKey:'dpapi:v1:fake'}),/ENCRYPTION_UNAVAILABLE/)
    for(const field of ['httpToken','wsToken']) await assert.rejects(s.updateQqConfig({[field]:'unsafe'}),/ENCRYPTION_UNAVAILABLE/)
    const locked=readConfig(dir,undefined,true)
    locked.providerProfiles['opencode-go']!.apiKey='unsafe'
    assert.throws(()=>saveConfig(dir,locked,undefined,true),/ENCRYPTION_UNAVAILABLE/)
    assert.deepEqual(disk(),old)
    await s.updateSettings({theme:'dark',traceLevel:'minimal'})
    await s.pickCustomMedia('chat-bg','assets/icon.png')
    assert.equal(disk().theme,'dark')
    for(const key of ['apiKey','providerProfiles','qq']) assert.deepEqual(disk()[key],old[key])
    assert.equal(readConfig(dir,codec).apiKey,'second')
})
test('R15 first explicit save chooses owner, failed credentials do not bind, reset is explicit',async t=>{
    const s=service(t)
    const bound=()=>one(s['db'],"select value_json from kv where key='owner.bound_qq'").value_json
    assert.equal(bound(),undefined)
    await assert.rejects(s.updateQqConfig({ownerQQ:'77',httpToken:'x'}),/ENCRYPTION_UNAVAILABLE/)
    assert.equal(bound(),undefined)
    await s.updateQqConfig({proactiveEnabled:false})
    assert.equal(bound(),undefined)
    await s.updateQqConfig({ownerQQ:'78'})
    assert.equal(bound(),'"78"')
    await assert.rejects(s.updateQqConfig({ownerQQ:'79'}),/OWNER_QQ_BOUND/)
    await s.updateQqConfig({ownerQQ:'79',confirmOwnerReset:true})
    assert.equal(bound(),'"79"')
})
for(const source of ['config','thread']) test('R15 immediate protection with existing '+source,async t=>{
    t.after(()=>s.close())
    const dir=temp(t)
    if(source==='config') saveConfig(dir,readConfig(dir))
    else{
        const seed=new DesktopService({dataDir:dir,smoke:true})
        thread(seed)
        await seed.close()
    }
    const s=new DesktopService({dataDir:dir,smoke:true})
    assert.equal(one(s['db'],"select value_json from kv where key='owner.bound_qq'").value_json,JSON.stringify(qqDefaults.ownerQQ))
    await assert.rejects(s.updateQqConfig({ownerQQ:'81'}),/OWNER_QQ_BOUND/)
})
test('R14 R18 same-ms notes, round replacement and removal replay over history',t=>{
    const s=service(t),m=s['qq']
    m.maintenanceNote('历史')
    const snap=s.getQqLive()
    m.maintenanceNote('新消息')
    const current=s.getQqLive()
    assert.ok(current.activityRevision>snap.activityRevision)
    const [a,b]=current.activities
    assert.ok(a&&b)
    b.at=a.at
    assert.notEqual(signalKey(a),signalKey(b))
    const replay=reconcile(snap.activities,snap.activityRevision,[a,b])
    assert.deepEqual(replay,current.activities)
    const round={id:'r',reason:'收到',start:1,steps:[]}
    const waiting={...b,round,kind:'waiting'},running={...waiting,id:'changed',kind:'round'}
    assert.equal(signalKey(waiting),'r:r')
    assert.deepEqual(applySignal([waiting],running),[running])
    assert.deepEqual(reconcile(replay,b.revision,[{...b,revision:b.revision+1,kind:'removed'}]),[a])
})
test('R17 actual processing start survives pending merge and completed metrics survive later cards',async t=>{
    const db=service(t)['db'],events:Activity[]=[]
    let now=Date.now()
    const social=new Reserved2(db,1,()=>now)
    const m=new Manager(db,{...qqDefaults,allowPrivate:[qqDefaults.ownerQQ]},()=>({provider:new MockProvider(()=>({content:'完成'}))}),()=>'',undefined,'',e=>events.push(e))
    Object.assign(m,{social,mode:'active',gate:()=>({canSend:true})})
    m['event']({post_type:'message',user_id:qqDefaults.ownerQQ,message_id:1,raw_message:'你好'})
    now+=10
    const job=social.take()!,pending=m['pending']!
    pending.receivedAt=now-20000
    const started=Date.now()
    await m['turn'](id,job.batch,m['epoch'],'message',job,started)
    const snap=m.getQqLive(),e=snap.activities.find(x=>x.round?.metrics)!
    assert.equal(e.round!.receivedAt,now-20000)
    assert.equal(e.round!.startedAt,started)
    assert.ok(e.round!.finishedAt!>=started)
    assert.equal(e.round!.id,pending.id)
    assert.equal(e.round!.delivered,0)
    assert.ok(events.every((v,i)=>!i||v.revision>events[i-1]!.revision))
    assert.equal(snap.activityRevision,events.at(-1)!.revision)
    assert.equal(headerRound([e,{...e,round:pending,kind:'waiting'},{...e,round:pending,label:'本轮已读'}]),e)
    await m.close()
})
test('R19 empty message IDs deduplicate by source and retain other incoming bubbles',t=>{
    const db=thread(service(t)),a=message('a'),b=message('b')
    for(const m of [a,b,a]) record(db,id,m)
    assert.notEqual(messageIdentity(a),messageIdentity(b))
    assert.deepEqual(transcript(db,id).map(m=>m.id),['in:source:a','in:source:b'])
})
test('R19 first visible bubble remains at same offset through history eviction and image resize',()=>{
    let y=90
    const bubble=(id:string,top:number)=>({dataset:{bubbleId:id},getBoundingClientRect:()=>({top,bottom:top+40})})
    const log={clientHeight:200,scrollTop:500,getBoundingClientRect:()=>({top:100}),querySelectorAll:()=>[bubble('old',20),bubble('visible',y)]} as unknown as HTMLElement
    const anchor=scrollAnchor(log)
    assert.deepEqual(anchor,{id:'visible',offset:-10})
    y-=50
    restoreAnchor(log,anchor)
    assert.equal(log.scrollTop,450)
    y=120
    restoreAnchor(log,anchor)
    assert.equal(log.scrollTop,480)
})
test('R19 placeholders reserve every attachment before any completion',()=>{
    const slots:string[]=[],finish:(()=>void)[]=[]
    orderedImages(['a','b','c'],()=>slots.push('')-1,(key,i)=>{
        assert.equal(slots.length,3)
        finish.push(()=>{slots[i]=key})
    })
    finish.reverse().forEach(f=>f())
    assert.deepEqual(slots,['a','b','c'])
})
test('R20 consecutive tool-only steps are distinct and calls restart at zero',()=>{
    const r:Round={start:1,reason:'测试',steps:[]},step=recorder(r,[])
    const call={name:'memory_search',arguments:'{}'}
    step('',[call,call]);step('',[call]);step('想想',[call])
    assert.deepEqual(r.steps.map(x=>[x.stepIndex,x.callIndex]),[[0,0],[0,1],[1,0],[2,-1],[2,0]])
    assert.deepEqual(r.steps.map((_,i)=>toolGroup(r.steps,i).length),[2,0,1,0,1])
})
test('R21 alarm and evening diary remain available without random proactive or boot task',t=>{
    const s=service(t)
    Object.assign(s['config'].qq,{enabled:true,allowPrivate:[qqDefaults.ownerQQ],proactiveEnabled:false})
    Object.assign(s['qq'],{status:()=>({canSend:true})})
    const caps=s.getBrainMap().capabilities
    assert.deepEqual(['随机主动找你','定时闹钟醒来','晚间 23:00 双日记','开机 90 秒日记补写'].map(name=>caps.find(c=>c.name===name)?.runnable),[false,true,true,false])
})
test('R22 cancellation and errors resync after clearing pending, handoff stays closed',async()=>{
    const state=new InstallState(),calls:string[]=[]
    const resync=async()=>{assert.equal(state.installPending,false);calls.push('sync')}
    await state.run(async()=>{assert.ok(state.installPending&&!state.shuttingDown);return false},resync)
    await assert.rejects(state.run(async()=>{throw Error('retry')},resync))
    await state.run(async()=>true,resync)
    assert.equal(state.shuttingDown,true)
    assert.equal(calls.length,2)
})
test('R23 normal quit wins preparation and close is shared, update owns irreversible handoff',async()=>{
    const a=new Shutdown()
    assert.ok(a.prepare())
    a.cancel()
    assert.equal(a.state,'running')
    assert.ok(a.prepare()&&a.quit())
    assert.throws(()=>a.handoff(),/CLOSING/)
    a.cancel()
    assert.equal(a.state,'quit-requested')
    let n=0
    const close=async()=>{n++}
    const p=a.closeService(close)
    assert.equal(a.closeService(close),p)
    await p
    assert.equal(n,1)
    const b=new Shutdown()
    b.prepare();b.handoff()
    assert.equal(b.quit(),false)
    assert.equal(b.state,'update-closing')
})
test('R24 confirmed text and live incoming search deduplicate indexed batches and redact secrets',t=>{
    const s=service(t),db=thread(s),a=message('a')
    record(db,id,a)
    record(db,id,message('b','海风新消息'))
    db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values('m','owner',?,'qq','user','m',?,100,100)").run(id,JSON.stringify([a]))
    indexLive(db,'owner','message','m')
    for(const [i,state] of ['confirmed','failed','confirmed'].entries())
        db.prepare("insert into deliveries(delivery_id,scope,thread_id,channel,turn_id,part_no,action,payload_json,payload_hash,state,created_at,updated_at,confirmed_at) values(?,'owner',?,'qq',?,0,?,?,'hash',?,1,1,?)")
            .run('d'+i,id,'t'+i,i===2?'sticker':'message',JSON.stringify({text:'海风 sk-secret123'}),state,state==='confirmed'?1:null)
    const find=(channel:'qq'|'desktop'|'all')=>s.searchMemory({text:'海风',mode:'current',limit:10,channel})
    assert.deepEqual(find('qq').map(x=>x.id).sort(),['in:source:a','in:source:b','out:d0'])
    assert.deepEqual(find('desktop'),[])
    assert.deepEqual(find('all'),find('qq'))
    assert.doesNotMatch(JSON.stringify(find('all')),/secret123/)
})
test('R25 live burst reuses inspection until message or active context revision changes',t=>{
    const s=service(t),db=thread(s)
    const inspect=()=>{s.getQqLive();return s['inspection']!}
    const first=inspect()
    record(db,id,message('a'))
    assert.equal(inspect(),first)
    db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values('m','owner',?,'qq','user','m','你好',1,1)").run(id)
    const second=inspect()
    assert.notEqual(second,first)
    assert.equal(inspect(),second)
    db.prepare("update kv set revision=revision+1 where key=?").run('context.active.'+id)
    assert.notEqual(inspect(),second)
})

test('R20 changing trace role clears stale toggle, countdown, visibility and open state',()=>{
    const badge={dataset:{due:'1'}}
    const node={dataset:{role:'actions'},ontoggle:()=>{},open:true,hidden:true,className:'signal actions pulse',
        querySelector:()=>badge} as unknown as HTMLDetailsElement
    resetTraceNode(node,'idea',false,false)
    assert.deepEqual([node.ontoggle,node.hidden,node.open,node.className,badge.dataset.due],[null,false,false,'signal idea',undefined])
    node.open=true
    resetTraceNode(node,'idea',true,false)
    assert.ok(node.open)
})
test('R23 quit during installer staging cancels without closing twice or launching',async t=>{
    const dir=resolve(temp(t)),installer='Yue Setup 0.2.8.exe',state=new Shutdown()
    const old=process.env.PORTABLE_EXECUTABLE_FILE
    delete process.env.PORTABLE_EXECUTABLE_FILE
    t.after(()=>{if(old!==undefined) process.env.PORTABLE_EXECUTABLE_FILE=old})
    writeFileSync(join(dir,installer),'mock')
    writeFileSync(join(dir,'update-manifest.json'),JSON.stringify({installer,version:'0.2.8',size:4,notes:[],
        releasedAt:new Date().toISOString(),sha256:createHash('sha256').update('mock').digest('hex')}))
    state.prepare()
    const result=await installUpdate('0.2.7',dir,{
        shadow:async()=>{state.quit();state.handoff()},
        close:async()=>assert.fail(),start:async()=>assert.fail(),exit:()=>assert.fail()
    })
    assert.equal(result.status,'cancelled')
    assert.equal(state.state,'quit-requested')
})
