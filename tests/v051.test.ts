import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {setup,id} from './qq-harness.js'
import {temp} from './helpers.js'
import {one,rows} from '../src/domain/types.js'
import {day,shanghai} from '../src/domain/time.js'
import {migrate} from '../src/db/migrate.js'
import {parseDueAt,defaultRemindWindow,getUpcomingCommitments} from '../src/memory/prospective.js'
import {insertCard} from '../src/memory/repository.js'
import {refreshCardDocument} from '../src/memory/search-projection.js'
import {extractEntities} from '../src/memory/entities.js'
import {recallWithTrace} from '../src/memory/recall.js'
import {inspectContext} from '../src/context/builder.js'
import {runChatTurn} from '../src/core/chat.js'
import {MockProvider} from '../src/gateway/providers.js'
import {readConfig,saveConfig} from '../src/desktop/config.js'
import {DesktopService} from '../src/desktop/service.js'
import {detectReturnBreak} from '../src/adapters/snowluma/reserved2.js'
import {executionCode,archiveExecution,inspectExecution} from '../src/ops/execution-archive.js'
import {runDailyReflection} from '../src/reflection/daily.js'

const wed=shanghai('2026-12-23'),fri=wed+2*day,h=3600000,scope='owner'
const pickup='星期五下班我接你'
const access={principalId:scope,threadId:'desktop',target:'desktop' as const,asOf:wed}
function desktop(t:TestContext){
    const {db}=setup(t)
    db.exec("insert into threads values('desktop','owner','desktop',null,0)")
    return db
}
test('051 北京时段、明确钟点和全天约定的夜间可见性',t=>{
    for(const [words,time] of [['早上 清晨 上班前',8.5],['上午',10],['中午 午休 午饭',12.5],['下午',15],
        ['放学 下班 傍晚',18],['晚饭 吃完饭 晚上 夜里 睡前',20],['下午五点半',17.5],['晚上八点半',20.5]] as const)
        for(const word of words.split(' ')) assert.equal(parseDueAt('星期五'+word,wed),fri+time*h,word)
    assert.equal(parseDueAt('午休',wed),wed+12.5*h)
    assert.equal(parseDueAt('晚上',wed),wed+20*h)
    assert.equal(parseDueAt('明早',wed),wed+day+8.5*h)
    assert.equal(parseDueAt('明晚',wed),wed+day+20*h)
    assert.equal(defaultRemindWindow(parseDueAt(pickup,wed)!,wed).remindWindowEnd,fri+day)
    assert.equal(defaultRemindWindow(fri+9*h,wed,'周五九点').remindWindowEnd,fri+15*h)
    const db=desktop(t)
    insertCard(db,{scope,id:'all',body:'周五去复查',kind:'commitment',createdAt:wed})
    assert.equal(getUpcomingCommitments(db,{...access,asOf:fri+23*h})[0]?.id,'all')
})
test('051 升级修复旧时间及图谱，保留已完成、过期和手动安排，重复启动不覆盖',t=>{
    const db=desktop(t)
    t.mock.method(Date,'now',()=>fri+16*h)
    for(const name of ['pick','event','done','custom','old'])
        insertCard(db,{scope,id:name,body:pickup,kind:name==='event'?'event':'commitment',createdAt:wed,
            dueAt:fri+({custom:12,old:2}[name]??9)*h,remindWindowEnd:fri+15*h,resolutionState:name==='done'?'done':'open'})
    db.exec("insert into memory_entities(entity_id,scope,canonical_name,entity_type,updated_at) values('bad','owner','抱抱','person',0)")
    migrate(db)
    const card=(key:string)=>one(db,'select * from memory_cards where id=?',key)
    for(const name of ['pick','event']){
        assert.equal(card(name).due_at,fri+18*h)
        assert.equal(card(name).remind_window_start,fri-18*h)
        assert.equal(card(name).remind_window_end,fri+day)
    }
    assert.equal(card('done').due_at,fri+9*h)
    assert.equal(card('custom').due_at,fri+12*h)
    assert.equal(card('old').due_at,fri+2*h)
    assert.equal(rows(db,"select * from memory_entities where canonical_name='抱抱'").length,0)
    db.prepare("update memory_cards set due_at=? where id='pick'").run(fri+9*h)
    migrate(db)
    assert.equal(card('pick').due_at,fri+9*h)
})
test('051 失败和中止不消耗召回，成功后进入冷却',async t=>{
    const db=desktop(t),message='蓝莓蛋糕'
    inspectContext(db,access)
    insertCard(db,{scope,id:'cake',body:'蓝莓蛋糕要冷藏',kind:'event',createdAt:wed-1000,eventAt:wed-2000})
    refreshCardDocument(db,scope,'cake',wed)
    const provider=new MockProvider(()=>({content:'记住啦'}))
    const q={...access,message,provider}
    await assert.rejects(runChatTurn(db,{...q,provider:new MockProvider(()=>{throw Error('AUTH')})}))
    const controller=new AbortController()
    await assert.rejects(runChatTurn(db,{...q,signal:controller.signal,onStepStart:()=>controller.abort()}))
    const result=await runChatTurn(db,q)
    assert.ok(result.recall.some(c=>c.id==='cake'))
    await runChatTurn(db,q)
    const trace=rows(db,'select * from recall_traces order by id')
    assert.deepEqual(trace.map(r=>r.invalidated),[1,1,0,0])
    for(const r of trace.slice(0,3)) assert.match(r.selected_json,/cake/)
    assert.match(trace[3]!.omitted_json,/repeat_cooldown/)
})
test('051 换密钥恢复重试耗尽的来信，不重复恢复或解冻 blocked',async t=>{
    let service:DesktopService
    t.after(()=>service?.close())
    const dataDir=temp(t),opts={dataDir,dbPath:join(dataDir,'test.db'),smoke:true}
    service=new DesktopService(opts)
    const s=service['qq']['social']
    s.receive(id,{msgId:'1',sourceKey:'1',speaker:id.slice(11),text:'在吗',at:false,poke:false},true)
    const r=s['rooms'][id]!
    const exhaust=()=>{for(let i=0;i<4;i++) s.finish(id,false,'message',0,true,1)}
    exhaust()
    assert.ok(r.exhausted)
    const now=Date.now()
    await service.updateSettings({apiKey:'synthetic-key'})
    assert.ok(!r.exhausted&&r.due>=now+1000&&r.retries===0)
    assert.equal(r.queue.length,1)
    exhaust()
    await service.updateSettings({apiKey:'synthetic-key'})
    assert.ok(r.exhausted)
    await service.close()
    service=new DesktopService(opts)
    assert.ok(service['qq']['social']['rooms'][id]?.exhausted)
    await service.close()
    // Simulate a process exit just after saving the replacement credentials.
    saveConfig(dataDir,{...readConfig(dataDir),apiKey:'saved-key',recoveryId:'new-revision'})
    service=new DesktopService(opts)
    assert.equal(service['qq']['social']['rooms'][id]?.exhausted,false)
    const restored=service['qq']['social']
    restored.finish(id,false,'message',0,false,1,0,0,'blocked',1)
    await service.updateSettings({apiKey:'another-key'})
    assert.ok(restored['rooms'][id]?.exhausted)
})
for(const outcome of ['confirmed','intentional-silence','blocked','retryable-failure','uncertain','handoff','partial'] as const)
    test('051 显式已读 210 '+outcome,t=>{
        const {social:s,push,room,advance}=setup(t)
        s.unread(id)
        Object.assign(s['rooms'][id]!,{next:208,covered:208,read:208})
        push('先回答');push('嗯')
        s.unread(id)
        advance(90001)
        s.mark(id,210)
        const clean=outcome==='confirmed'||outcome==='intentional-silence'
        s.finish(id,true,'message',outcome==='intentional-silence'?0:1,outcome==='partial',209,209,outcome==='uncertain'?210:0,
            outcome==='handoff'||outcome==='partial'?'confirmed':outcome,undefined,outcome==='handoff')
        if(clean){
            assert.equal(room().read,210)
            assert.equal(s.queued(id).length,0)
            assert.equal(room().due,0)
        }else assert.ok(room().read<=209)
    })
test('051 口语离开、上下文确认和取消',t=>{
    const {social:s,room,push}=setup(t)
    for(const text of ['我这就去洗','那我快点洗','我去洗一下','先去洗头']) assert.equal(detectReturnBreak(text)?.min,18)
    assert.equal(detectReturnBreak('这就去'),undefined)
    assert.equal(detectReturnBreak('这就去？','去洗澡吧'),undefined)
    assert.equal(detectReturnBreak('行，我去','吃饭吧')?.min,22)
    assert.equal(detectReturnBreak('马上回来','去忙吧')?.max,28)
    s.sent(id,'这就去','去洗澡吧')
    assert.ok(room().returnFollowup)
    push('还有件重要的事')
    assert.equal(room().returnFollowup,undefined)
    s.sent(id,'我这就去洗')
    s.sent(id,'晚安')
    assert.equal(room().returnFollowup,undefined)
})
test('051 过滤噪声、人名和地点误判，保留外婆关联',t=>{
    const db=desktop(t)
    for(const term of '抱抱 贴贴 亲亲 老忘 老想 天总 饭总 我我 觉觉 找个小馆 发评论区 去评论区 看评论区'.split(' '))
        assert.deepEqual(extractEntities('喜欢'+term,term,term),[],term)
    for(const topic of '旧记忆 新记忆 日常 作息 吃饭 称呼 感情 喜好 约定 身体 吃醋 聊天 习惯 计划 安排 生活 状态'.split(' '))
        assert.deepEqual(extractEntities('散步',topic,topic),[])
    for(const body of ['老家住着外婆','外婆忌甜食','已经一下刚才安']){
        insertCard(db,{scope,id:body,body,kind:'fact',createdAt:wed-1})
        refreshCardDocument(db,scope,body,wed)
    }
    const ask=(text:string)=>recallWithTrace(db,{...access,text,mode:'current',limit:5})
    for(const word of ['安','行','嗯','好']) assert.equal(ask(word).gate,'query_gate')
    for(const word of ['安','已经','一下','刚才']) assert.equal(ask(word).selected.length,0)
    assert.ok(ask('下周回老家').selected.some(c=>c.id==='外婆忌甜食'&&c.via==='entity:外婆'))
})
test('051 执行记录只保留安全代码和工具名',t=>{
    const dir=temp(t)
    for(const code of ['AUTH','UPSTREAM','BAD_REQUEST','INVALID_RESPONSE','TRUNCATED_STREAM','EMPTY_STREAM','STREAM_ERROR','PROVIDER_ERROR'])
        assert.equal(executionCode(code),code)
    assert.equal(executionCode('AUTH secret'),'')
    for(const tool of ['memory_expand','memory_timeline']) archiveExecution(dir,id,{tool,status:'失败',code:'AUTH'})
    assert.deepEqual(inspectExecution(dir,id).map(r=>r.tool),['memory_expand','memory_timeline'])
})
for(const delivered of [true,false]) test('051 次晨补记核对起床提醒 '+delivered,async t=>{
    const {db}=setup(t),body='明早七点提醒我起床',at=wed+22*h
    db.prepare("insert into threads values(?,'owner','qq',?,0)").run(id,id)
    db.prepare("insert into qq_incoming values(?,'1',?,?)").run(id,body,at)
    const sent=wed+day+7*h+12*60000
    t.mock.method(Date,'now',()=>sent+4*60000)
    db.prepare(`insert into deliveries(delivery_id,scope,thread_id,turn_id,channel,action,part_no,payload_json,payload_hash,state,created_at,updated_at,confirmed_at)
        values('wake','owner',?,'t','qq','message',0,?,'x','confirmed',?,?,?)`).run(id,JSON.stringify({text:delivered?'快起床啦':'早安'}),sent,sent,sent)
    const facts=[{body,speaker:'user',kind:'commitment',category:'明天要记得',sourceMessageIds:['in:'+JSON.stringify([id,'1'])]}]
    const provider=new MockProvider(()=>({content:JSON.stringify({facts})}))
    await runDailyReflection(db,{...access,threadId:id,target:'qq-reserved2',asOf:wed+day-1,provider})
    assert.equal(one(db,'select resolution_state s from memory_cards').s,delivered?'mentioned':'open')
})
