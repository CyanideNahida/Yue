import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {runInNewContext} from 'node:vm'
import {memory,temp,q} from './helpers.js'
import {migrate} from '../src/db/migrate.js'
import {active,buildContext,publish} from '../src/context/builder.js'
import {hash} from '../src/domain/identity.js'
import {one,rows,type YueDatabase} from '../src/domain/types.js'
import {day,shanghai} from '../src/domain/time.js'
import {polarityConflict} from '../src/memory/polarity.js'
import {saveFacts} from '../src/compression/guard.js'
import {resolveDisputedCard} from '../src/memory/temporal.js'
import {readConfig} from '../src/desktop/config.js'
import {exportPortable,restorePortable} from '../src/db/portable-export.js'
import {MockProvider} from '../src/gateway/providers.js'
import {Reserved2} from '../src/adapters/snowluma/reserved2.js'
import {runWeeklyDistill} from '../src/reflection/weekly.js'
import {ownerConversation} from '../src/reflection/evidence.js'
import {scheduleDailyReflection} from '../src/reflection/daily.js'
import {scheduleMaintenance} from '../src/reflection/maintenance.js'
import {recordContextSample,calibrateContextTokens} from '../src/context/calibration.js'

const id='qq:private:77',sun=shanghai('2026-12-20'),night=sun+22*3600000
const qq={principalId:'owner',threadId:id,target:'qq-reserved2' as const,asOf:night}
const desk={...q(''),target:'desktop' as const}
function setup(t:TestContext){
    const db=memory(t)
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('qq:private:77','owner','qq','qq:private:77',0)")
    return db
}
function message(db:YueDatabase,n:number,body:string){
    const key='m'+n
    db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values(?,'owner',?,'qq','user',?,?,?,?)").run(key,id,key,body,n,n)
    return {id:key,role:'user',body,occurred_at:n}
}
function fact(db:YueDatabase,n:number,body:string,confidence=.95,keyed=true){
    const m=message(db,n,body)
    return saveFacts(db,'owner',sun+1400*60000,[m],[{speaker:'user',body,confidence,sourceMessageIds:[m.id],
        ...(keyed?{subject_key:'user',predicate_key:'drink'}:{})}])[0]!
}
function history(db:YueDatabase,n:number){
    const body='要点'+n+'号'+'甲'.repeat(520)+'结尾'+n+'号'
    const origin='episode'+n
    db.prepare("insert into episodes(id,scope,thread_id,kind,body,started_at,ended_at,created_at,content_hash) values(?,'s','t','conversation',?,?,?,?,?)")
        .run(origin,body,n,n+10,100+n,hash(body))
    publish(db,desk,active(db,desk),n,'交接',body,origin)
}
test('033 P0-01 旧库回填、重复迁移和删除失效',t=>{
    const db=memory(t)
    history(db,1)
    db.exec('delete from segment_episode')
    migrate(db)
    migrate(db)
    assert.equal(one(db,'select count(*) n from segment_episode').n,1)
    const prefix=()=>JSON.stringify(buildContext(db,desk).prefix)
    assert.match(prefix(),/要点1号/)
    db.exec("delete from episodes where kind='conversation'")
    assert.doesNotMatch(prefix(),/要点1号/)
    db.exec('delete from segment_episode')
    assert.doesNotMatch(prefix(),/要点1号/)
})
test('033 P0-02 弱否定待确认、分时和一次性事件可共存',t=>{
    for(const x of ['不太喜欢','不怎么喜欢','没那么喜欢','不太爱','不怎么爱'])
        assert.ok(polarityConflict('我喜欢咖啡','我'+x+'咖啡'))
    assert.ok(!polarityConflict('我早上喝牛奶','我晚上改喝温水'))
    assert.ok(!polarityConflict('我今天吃了苹果','我明天早餐改吃面包'))
    const db=setup(t),a=fact(db,1,'我喜欢咖啡',1,false),b=fact(db,2,'我不太喜欢咖啡',1,false)
    assert.equal(one(db,"select old_id from card_conflicts join memory_cards on id=card_id where id=? and state='disputed'",b).old_id,a)
    assert.equal(one(db,'select state from memory_cards where id=?',a).state,'active')
})
const topics=Array.from({length:5},(_,i)=>({topic:'周主题'+i,sourceMessageIds:['m'+(sun+i)]}))
const weekly=new MockProvider(()=>({content:JSON.stringify({cards:topics,handoff:'周末见'})}))
test('033 P0-03 换机恢复完成标记并清理旧锁，丢失周锁仍去重',async t=>{
    const db=setup(t),dir=temp(t),file=join(dir,'portable'),c=readConfig(dir)
    c.qq.ownerQQ='77'
    for(let i=0;i<5;i++) message(db,sun+i,'主题记录'+i)
    const input={...qq,provider:weekly}
    assert.equal((await runWeeklyDistill(db,input)).length,5)
    db.exec("insert into kv values('owner','reflection.qq:private:77.2026-12-20','true',1,1)")
    exportPortable(db,file,c)
    db.exec("delete from kv where key glob 'weekly.*' or key glob 'reflection.*'")
    for(const key of ['weekly.old','reflection.old','empty.reflection.old','x.retry'])
        db.prepare("insert into kv values('owner',?,'true',1,1)").run(key)
    await restorePortable(db,file,dir,'77')
    assert.equal(one(db,"select count(*) n from kv where key like '%.old' or key like '%.retry'").n,0)
    assert.equal(one(db,"select count(*) n from kv where key like '%.2026-12-20'").n,2)
    db.exec("delete from kv where key glob 'weekly.*'")
    assert.deepEqual(await runWeeklyDistill(db,input),[])
    assert.equal(one(db,"select count(*) n from memory_cards where scope='owner'").n,5)
})
test('033 P1-01 第11秒来信后完整静默12秒',async t=>{
    t.mock.timers.enable({apis:['setTimeout','Date'],now:sun})
    const s=new Reserved2(setup(t),20000,()=>Date.now())
    assert.equal(s.validateWait({}).timeout,30000)
    assert.equal(s.validateWait({timeoutMs:3500}).timeout,3500)
    const wait=s.wait(id,{},new AbortController().signal)
    t.mock.timers.tick(11000)
    s.receive(id,{msgId:'x',sourceKey:'x',speaker:'77',text:'补充',at:false,poke:false},true)
    await Promise.resolve()
    let done=false
    void wait.then(()=>done=true)
    t.mock.timers.tick(11999)
    await new Promise(r=>setImmediate(r))
    assert.ok(!done)
    t.mock.timers.tick(1)
    assert.ok((await wait).quiet)
})
test('033 P1-02 追踪继任者并同步剩余争议',t=>{
    const db=setup(t),a=fact(db,1,'喝茶'),c=fact(db,2,'喝水',.5),d=fact(db,3,'喝汤',.5),b=fact(db,4,'喝奶')
    resolveDisputedCard(db,{scope:'owner',cardId:c,action:'adopt',at:night})
    assert.equal(one(db,'select superseded_by from memory_cards where id=?',a).superseded_by,b)
    assert.equal(one(db,'select superseded_by from memory_cards where id=?',b).superseded_by,c)
    assert.equal(one(db,'select old_id from card_conflicts where card_id=?',d).old_id,c)
    assert.deepEqual(rows(db,"select id from memory_cards where scope='owner' and state='active'").map(r=>r.id),[c])
})
test('033 P1-03 10点变化与23:20处理分离',t=>{
    const db=setup(t),at=sun+36000000,a=fact(db,sun,'喝茶'),b=fact(db,at,'喝奶')
    assert.equal(one(db,'select valid_to from memory_cards where id=?',a).valid_to,at)
    const card=one(db,'select * from memory_cards where id=?',b)
    assert.deepEqual([card.valid_from,card.created_at,card.updated_at],[at,sun+84000000,sun+84000000])
})
test('033 P1-04 多轮保留各来源首尾且有界',t=>{
    const db=memory(t)
    for(let i=1;i<=24;i++) history(db,i)
    const ctx=buildContext(db,desk),past=ctx.view.segments.filter(s=>s.kind==='episode')
    assert.ok(past.length<=8&&past.reduce((n,s)=>n+s.tokens,0)<=12000)
    for(let i=1;i<=24;i++) for(const k of ['要点','结尾']) assert.ok(JSON.stringify(ctx.prefix).includes(k+i+'号'))
})
test('033 P1-05 周末超过600条仍覆盖七天',t=>{
    const db=setup(t)
    for(let i=1;i<=6;i++) message(db,sun-i*day,'重点'+i)
    for(let i=0;i<700;i++) message(db,sun+i,'周末闲聊'+i)
    const result=ownerConversation(db,id,sun-6*day,night)
    assert.equal(result.length,600)
    assert.ok(result.reduce((n,m)=>n+m.body.length,0)<=48000)
    assert.equal(new Set(result.map(m=>Math.floor((m.occurred_at-sun)/day))).size,7)
})
test('033 P1-06 当晚空检查后补聊只执行一次',async t=>{
    const db=setup(t),provider=new MockProvider(()=>({content:'{"facts":[]}'}))
    let now=night
    const s=scheduleDailyReflection(db,()=>({...qq,threadId:'desktop',ownerQQ:'77',provider}),fn=>fn(),()=>now)
    t.after(()=>s.close())
    now=sun+84000000
    await s.tick()
    assert.ok(one(db,"select key from kv where key like 'empty.reflection.%'").key)
    now+=300000
    message(db,now,'补聊了')
    await s.tick()
    await s.tick()
    assert.equal(provider.calls.length,1)
    assert.equal(one(db,"select count(*) n from kv where key like 'empty.reflection.%.2026-12-20'").n,0)
})
test('033 P1-07 长尾跳过，正常样本平滑',t=>{
    const db=memory(t),e={scope:'s',threadId:'t',provider:'p',model:'m',at:1}
    assert.ok(recordContextSample(db,'k',e,120,100,2,100))
    assert.ok(!recordContextSample(db,'k',e,500,900,2,100))
    assert.equal(calibrateContextTokens(db,'k',100,50),130)
    recordContextSample(db,'k',e,120,140,2,100)
    assert.equal(calibrateContextTokens(db,'k',100,50),138)
})
test('033 P1-08 恢复重置周任务耗尽状态',async t=>{
    const db=setup(t),provider=new MockProvider(()=>({content:JSON.stringify({cards:topics,handoff:'交接'})}))
    let now=night-1
    const s=scheduleMaintenance(db,()=>({enabled:true,ownerQQ:'77',models:()=>({...qq,provider})}),fn=>fn(),()=>now)
    t.after(()=>s.close())
    now++
    await s.tick()
    for(let i=0;i<5;i++) message(db,sun+i,'主题记录'+i)
    await s.tick()
    assert.equal(provider.calls.length,0)
    s.reset()
    await s.tick()
    assert.equal(provider.calls.length,1)
})
test('033 P2-01 来源起止时间跨级传递',t=>{
    const db=memory(t)
    for(let i=1;i<=12;i++) history(db,i)
    const r=one(db,'select * from episode_rollups where level=3')
    assert.deepEqual([r.period_start,r.period_end],[1,17])
})
test('033 P2-02 旧主题失败回读晚于第二次保存',async()=>{
    const js=readFileSync('dist/src/desktop/renderer/app.js','utf8')
    const buttons=['dark','light'].map(themeId=>({dataset:{themeId},onclick:async()=>{}}))
    let theme='navy',finish!:(v:unknown)=>void
    const read=new Promise(r=>finish=r)
    runInNewContext(js.slice(js.indexOf('let themeSeq'),js.indexOf("field('webSearch').onchange")),{
        document:{querySelectorAll:()=>buttons,documentElement:{dataset:{theme}}},
        markTheme:(v:string)=>theme=v,handle:()=>{},y:{getSettings:()=>read,updateSettings:async(v:{theme:string})=>{
            if(v.theme==='dark') throw Error()
            return v
        }}
    })
    const first=buttons[0]!.onclick()
    await new Promise(r=>setImmediate(r))
    await buttons[1]!.onclick()
    finish({theme:'navy'})
    await first
    assert.equal(theme,'light')
})
