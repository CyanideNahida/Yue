import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {memory} from './helpers.js'
import {executeTool} from '../src/core/tools.js'
import {day,shanghai} from '../src/domain/time.js'
import {one} from '../src/domain/types.js'
import {catchUpDiary} from '../src/reflection/maintenance.js'
import {MockProvider} from '../src/gateway/providers.js'
import {Reserved2} from '../src/adapters/snowluma/reserved2.js'
import {qqDefaults} from '../src/desktop/config.js'

const q={threadId:'qq:private:77',principalId:'owner',target:'qq-reserved2' as const,asOf:shanghai('2026-12-24','23:00'),diaryCheck:true}
function setup(t:TestContext){
    const db=memory(t)
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('qq:private:77','owner','qq','77',0)")
    return db
}
test('v055 diary limits count newest public entries and deny private reads',t=>{
    const db=setup(t)
    const bodies=['今晚。'.repeat(201),'昨天散步。','前天喝茶。','更早。']
    bodies.forEach((body,i)=>executeTool(db,{...q,asOf:q.asOf-i*day},'diary_write',{book:'owner',body}))
    executeTool(db,q,'diary_write',{book:'self',body:'PRIVATE_SENTINEL'})
    const read=(limit:number)=>executeTool(db,q,'diary_read',{book:'owner',limit})
    assert.deepEqual(read(1),bodies.slice(0,1))
    assert.deepEqual(read(3),bodies.slice(0,3))
    assert.deepEqual(executeTool(db,q,'diary_read',{}),bodies.slice(0,3))
    assert.deepEqual(read(20),bodies)
    assert.throws(()=>read(21),/INVALID_LIMIT/)
    assert.throws(()=>executeTool(db,q,'diary_read',{book:'self'}),/ACCESS_DENIED/)
})
test('v055 catch-up excludes a diary saved while the model was responding',async t=>{
    const db=setup(t)
    db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at,turn_id) values('m','owner',?,'qq','user','s','今晚散步',?,?,'t')").run(q.threadId,q.asOf-100,q.asOf-100)
    executeTool(db,q,'diary_write',{book:'self',body:'PRIVATE_SENTINEL'})
    const write=()=>executeTool(db,q,'diary_write',{book:'owner',body:'今晚散步。'})
    const provider=new MockProvider(()=>{
        write()
        return {content:'',tool_calls:[{id:'d',type:'function',function:{name:'diary_write',arguments:'{"body":"补写。"}'}}]}
    })
    assert.deepEqual(await catchUpDiary(db,{...q,provider}),[])
    assert.equal(provider.calls.length,1)
    assert.deepEqual(write(),{ok:true,status:'already_written',note:'今日该本已保存，无需重写或回读。'})
    assert.equal(one(db,"select count(*) n from episodes where kind='diary'").n,1)
    assert.deepEqual(await catchUpDiary(db,{...q,provider}),[])
})
for(const [time,idle,roll,expected,percent] of [
    ['00:03',120,.999,'本次未打扰',12],['02:30',300,.999,'本次未打扰',14],
    ['06:59',120,.01,'主动醒来',12],['07:00',120,.999,'久等放行',82],['07:35',120,.999,'久等放行',82]
] as const) test('v055 cold proactive check at Beijing '+time,t=>{
    const db=setup(t)
    const end=shanghai('2026-12-25',time)
    let now=end-idle*60000
    const social=new Reserved2(db,0,()=>now,()=>roll)
    const c={...qqDefaults,enabled:true,ownerQQ:'77',allowPrivate:['77'],probability:.3,checkIntervalMaxMs:1200000}
    const notes:string[]=[]
    const tick=()=>social.scheduled(c,true,false,x=>notes.push(x))?.reason
    assert.equal(tick(),undefined)
    now=end
    assert.equal(tick(),expected==='本次未打扰'?undefined:'proactiveCheck:cold')
    assert.equal(notes.at(-1),'主动检查：距上次聊 '+idle+' 分钟，'+expected+' · 概率 '+percent+'%')
})
