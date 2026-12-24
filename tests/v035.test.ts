import test from 'node:test'
import assert from 'node:assert/strict'
import {harness,id,setup,send} from './qq-harness.js'
import {timeline,applySignal,reconcile} from '../src/desktop/renderer/live-state.js'
import type {LiveActivity} from '../src/desktop/api.js'
import {turnProblem} from '../src/adapters/snowluma/manager.js'
import {Reserved2,detectReturnBreak} from '../src/adapters/snowluma/reserved2.js'
import {createProvider,GatewayError} from '../src/gateway/client.js'
import {qqDefaults} from '../src/desktop/config.js'
import {buildContext} from '../src/context/builder.js'
import {executeTool} from '../src/core/tools.js'

const now=Date.parse('2026-12-21T01:00:00+08:00'),minute=60000,day=86400000
const c={...qqDefaults,allowPrivate:[qqDefaults.ownerQQ],enabled:true,idleThresholdMs:day,minGapMs:day}
const event=(age:number,kind='check',label='主动检查：冷却中'):LiveActivity=>({
    at:now-age,id:String(age),revision:1,kind,label,summary:''
})
test('035 北京时间、24 小时边界、日期和页数按需展开',()=>{
    const list=[event(day),...Array.from({length:23},(_,i)=>event(day+i+1)),
        ...Array.from({length:6},(_,i)=>event(day*(i+2)))]
    const open=new Map<string,boolean>(),pages=new Map<string,number>()
    const render=()=>timeline(list,now,true,open,pages)
    const first=render()
    assert.equal(first.filter(r=>r.event).length,1)
    assert.equal(first.filter(r=>r.control==='archive').length,5)
    assert.equal(first[1]?.title,'昨天 · 12-20')
    assert.equal(first[1]?.badge,'23 条')
    open.set(first[1]!.key,true)
    assert.equal(render().filter(r=>r.event).length,19)
    pages.set(first[1]!.key,36)
    pages.set('dates',10)
    assert.equal(render().filter(r=>r.event).length,24)
    assert.equal(render().filter(r=>r.control==='archive').length,7)
})
test('035 连续静默与唤醒分开，实时刷新保留展开状态',()=>{
    const list=[event(5),event(4),event(3,'check','主动醒来'),event(2),event(1)]
    const open=new Map<string,boolean>()
    const render=(l:LiveActivity[],full=false)=>timeline(l,now,full,open,new Map())
    assert.equal(render(list,true).length,5)
    assert.equal(render(list).length,3)
    open.set(render(list)[0]!.key,true)
    const added=event(0)
    assert.equal(render(applySignal(list,added)).filter(r=>r.event).length,4)
    assert.equal(render(reconcile(structuredClone(list),0,[added]))[0]?.open,true)
})
test('035 活跃回合和最近两个完成回合优先，较早完成回合可展开',()=>{
    const list=[4,3,2,1].map(age=>({...event(age,'round','已完成'),round:{id:'r'+age,reason:'消息',start:now-5000,finishedAt:now-age,steps:[]}}))
    const open=new Map<string,boolean>()
    const render=()=>timeline([...list,event(day+1,'waiting'),event(day+2,'round')],now,false,open,new Map())
    assert.equal(render().filter(r=>r.event).length,4)
    open.set(render().find(r=>r.control==='compact')!.key,true)
    assert.equal(render().filter(r=>r.event).length,5)
})
test('035 错误提示只使用白名单文案',()=>{
    for(const [codes,message] of [
        ['TIMEOUT','模型回复超时，稍后会自动重试'],
        ['NETWORK UPSTREAM TRUNCATED_STREAM EMPTY_STREAM STREAM_ERROR','模型服务临时波动，稍后会自动重试'],
        ['AUTH BAD_REQUEST INVALID_CONFIG','模型接口或密钥异常，请检查设置里的模型配置'],
        ['RATE_LIMIT','接口请求太频，稍后会自动重试'],['ABORTED',''],
        ['https://example.invalid/key','本轮回复未完成，稍后会自动重试']
    ] as const) for(const code of codes.split(' ')) assert.equal(turnProblem(new GatewayError(code)),message)
})
test('035 真实管理器超时重试恢复后移除提示',async t=>{
    const h=harness(t)
    t.mock.method(h.provider,'complete',async()=>{throw new GatewayError('TIMEOUT')},{times:1})
    h.receive('来信')
    h.advance()
    await h.manager['tick']()
    assert.equal(h.manager['problem'],turnProblem('TIMEOUT'))
    h.advance(5001)
    await h.manager['tick']()
    assert.equal(h.manager['problem'],'')
    assert.equal(h.room().queue.length,0)
})
test('035 默认 90 秒、独立覆盖和主动中止',async t=>{
    const times:number[]=[]
    t.mock.method(AbortSignal,'timeout',(n:number)=>{times.push(n);return new AbortController().signal})
    const p=createProvider({provider:'deepseek'},async(_,init)=>{
        init?.signal?.throwIfAborted()
        return Response.json({choices:[{message:{content:'ok'}}]})
    })
    const q={messages:[],session:'s',requestId:'r',purpose:'chat' as const,step:0}
    await p.complete(q)
    await p.complete({...q,timeoutMs:150000})
    await assert.rejects(p.complete({...q,signal:AbortSignal.abort()}),/ABORTED/)
    assert.deepEqual(times,[90000,150000,90000])
})
test('035 短暂离开识别和告别排除',()=>{
    for(const [min,max,texts] of [[18,32,'去洗澡 先去洗个澡 洗完澡找你 去吹个头发 吹完头发回你'],
        [22,38,'先去吃个饭 吃完回你 去弄点吃的 洗完碗叫你'],[15,28,'一会儿回来 等会儿聊 忙完就找你 过会儿叫你 稍微歇会儿回来']] as const){
        for(const text of texts.split(' ')){
            const hint=detectReturnBreak(text)
            assert.deepEqual([hint?.min,hint?.max],[min,max])
        }
    }
    assert.equal(detectReturnBreak('那我去洗澡啦，你也去歇会儿吧')?.reason,'刚才说去洗澡，差不多洗完回来接话')
    assert.equal(detectReturnBreak('我去吃饭，你先去吹头发')?.min,22)
    for(const text of ['你去吃饭','你先去吹头发','晚安，我去洗澡','等会聊，明天见','先睡了，忙完找你','你去洗澡吧','不去洗澡','好'])
        assert.equal(detectReturnBreak(text),undefined)
})
test('035 短休只豁免主人已展示完的消息，标已读仍观察',t=>{
    const {social:s,push,advance}=setup(t)
    push()
    advance()
    s.take()
    for(const sleepMs of [5*minute,120*minute]) s.configure(id,{sleepMs,mode:'diving'})
    assert.throws(()=>s.mark(id),/PRE_SLEEP_WAIT/)
    for(const config of [{sleepMs:120*minute+1},{sleepMs:minute},{mode:'diving'},{sleepMs:10*minute,private:false}])
        assert.throws(()=>s.configure(id,config),/PRE_SLEEP_WAIT/)
    push('还有')
    assert.throws(()=>s.configure(id,{sleepMs:20*minute}),/PRE_SLEEP_WAIT/)
})
for(const ack of ['行','去吧','行吧','好呀','好嘞','快去吧','洗完找我','忙完找我','回来找我','等你回来','嗯嗯去吧']) test('035 送别 '+ack+' 后重启仍能接话，绕开随机冷却且不连锁',t=>{
    const {db,social:s,clock,push,advance,room}=setup(t)
    s.sent(id,'我先去洗澡')
    const due=room().returnFollowup.dueAt
    advance(2*minute)
    push(ack)
    advance()
    s.take()
    s.finish(id,false,'message')
    assert.equal(room().returnFollowup.originSeq,1)
    const restored=new Reserved2(db,1,clock)
    const tick=()=>restored.scheduled(c,true,false,()=>{})
    assert.equal(tick(),undefined)
    advance(due-clock())
    const job=tick()
    assert.equal(job?.reason,'returnFollowup')
    assert.match(job&&'material' in job?job.material:'',/我先去洗澡/)
    restored.sent(id,'等会儿回来')
    restored.finish(id,true,'returnFollowup',1)
    assert.equal(room().returnFollowup,undefined)
    assert.equal(room().unansweredProactive,1)
    assert.equal(room().proactiveReserved,false)
    assert.equal(room().count,0)
    assert.equal(tick(),undefined)
})
for(const text of ['我有个问题','晚安','别再主动找我']) test('035 立即取消 '+text,t=>{
    const {social:s,push,room}=setup(t)
    s.sent(id,'忙完找你')
    assert.ok(room().returnFollowup)
    push(text)
    assert.equal(room().returnFollowup,undefined)
})
test('035 主人独享、显式闹钟优先、过期与忙碌只消费一次',t=>{
    const {social:s,room,advance,clock}=setup(t)
    s.sent('qq:private:123','我去洗澡')
    assert.equal(s['rooms']['qq:private:123']?.returnFollowup,undefined)
    s.sent(id,'去洗澡')
    s.configure(id,{sleepUntil:clock()+minute})
    assert.equal(room().returnFollowup,undefined)
    advance(minute)
    assert.equal(s.scheduled(c,true,false,()=>{})?.reason,'timeout')
    s.finish(id,true,'timeout')
    for(const reason of ['busy','expired','cap','disabled','failed']){
        s.sent(id,'我去洗澡')
        const r=s['rooms'][id]!
        r.unansweredProactive=reason==='cap'?3:0
        advance((reason==='expired'?130:33)*minute)
        if(reason==='failed') r.failureUntil=clock()+minute
        assert.equal(s.scheduled({...c,proactiveEnabled:reason!=='disabled'},true,reason==='busy',()=>{}),undefined)
        assert.equal(room().returnFollowup,undefined)
    }
})
test('035 模拟确认投递、送别、到点接话和显式短休工具',async t=>{
    const h=harness(t)
    let first=true
    await h.run(i=>first&&i===0?[send('我先去洗个澡')]:[])
    first=false
    const due=h.room().returnFollowup.dueAt
    h.advance(2*minute)
    h.receive('去吧')
    h.advance()
    await h.manager['tick']()
    assert.equal(h.room().returnFollowup.dueAt,due)
    h.advance(due-h.clock())
    Object.assign(h.manager,{c})
    await h.manager['tick']()
    const tail=h.provider.calls.at(-1)!.messages.map(m=>m.content).join('')
    assert.match(tail,/短暂离开后回来/)
    assert.match(tail,/你当时说：「我先去洗个澡」/)
    assert.equal(h.room().returnFollowup,undefined)
    await h.run(i=>i===0?[send('我先去吃个饭')]:i===1?[['qq_set_wake_config',{sleepMs:20*minute}]]:[])
    assert.equal(h.room().returnFollowup,undefined)
    assert.equal(h.room().config.sleepUntil,h.clock()+20*minute)
})
test('035 只在动态尾部带回原话，冻结前缀不变且私密日记隔离',t=>{
    const {db}=setup(t)
    db.prepare("insert into threads values(?,'owner','qq',?,0)").run(id,id)
    const q={principalId:'owner',threadId:id,target:'qq-reserved2' as const,asOf:now,input:'[]'}
    executeTool(db,{...q,diaryCheck:true},'diary_write',{private:true,body:'绝密测试段落'})
    const a=buildContext(db,{...q,wake:{reason:'message'}})
    const b=buildContext(db,{...q,wake:{reason:'returnFollowup',material:'先去吹个头发'}})
    assert.deepEqual(a.prefix,b.prefix)
    assert.equal(a.view.prefixHash,b.view.prefixHash)
    assert.match(a.tailNote,/qq_memory_append 留条 pendingThought/)
    assert.doesNotMatch(a.tailNote,/\bmemory_append\b/)
    assert.match(b.tailNote,/先去吹个头发/)
    assert.match(b.tailNote,/他还没回/)
    assert.doesNotMatch(JSON.stringify(b),/绝密测试段落/)
})
