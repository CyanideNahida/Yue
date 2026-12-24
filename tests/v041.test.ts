import test from 'node:test'
import assert from 'node:assert/strict'
import {harness,setup,id,send} from './qq-harness.js'
import {runChatTurn} from '../src/core/chat.js'
import {MockProvider} from '../src/gateway/providers.js'
import {completionLabel,roundMetrics} from '../src/adapters/snowluma/live.js'
import {foldWaits,memoryBadges,dueLabel} from '../src/desktop/renderer/live-state.js'

for(const [name,label] of [['qq_mark_read','部分操作未完成'],['qq_set_wake_config','唤醒配置未生效']] as const){
    test('041 READ_GAP '+name,async t=>{
        const h=harness(t)
        await h.run(()=>[[name,{throughSeq:2}]])
        assert.equal(h.results()[0].reason,'READ_GAP')
        assert.equal(h.provider.calls.length,2)
        assert.equal(h.round().hadToolFailure,true)
        assert.equal(h.round().stopReason,'tool_failure')
        assert.ok(h.live().some(e=>e.label.startsWith(label)))
    })
}
test('041 successful retry clears wake warning',async t=>{
    const h=harness(t)
    await h.run(i=>i<2?[['qq_set_wake_config',{throughSeq:i?1:2}]]:[])
    assert.equal(h.round().wakeFailed,false)
    assert.equal(h.round().hadToolFailure,true)
    assert.ok(h.live().some(e=>e.label.startsWith('已完成')))
})
test('041 forbidden rewrite then freeze',async t=>{
    const h=harness(t)
    await h.run(()=>[send('记住了')])
    const [a,b]=h.results()
    assert.match(a.hint,/换个自然/)
    assert.match(b.hint,/上条仍含禁用词或评判口吻/)
    assert.doesNotMatch(b.hint,/记住了/)
    assert.equal(h.provider.calls.length,3)
    assert.equal(h.writes.length,0)
    assert.equal(h.social.take()?.batch.length,1)
})
test('041 90 second wait excluded from model speed, frozen prefix and cap',async t=>{
    const {db,clock}=setup(t)
    db.prepare("insert into threads values(?,'owner','qq',?,0)").run(id,id)
    t.mock.timers.enable({apis:['Date'],now:clock()})
    const provider=new MockProvider(r=>{
        t.mock.timers.tick(2000)
        return {content:'',usage:{prompt_tokens:100,completion_tokens:42},tool_calls:r.step?[]:[
            {id:'wait',type:'function',function:{name:'qq_wait_for_messages',arguments:'{}'}}]}
    })
    const run=(maxToolSteps:number)=>runChatTurn(db,{provider,principalId:'owner',threadId:id,target:'qq-reserved2',
        message:'[]',asOf:clock(),maxToolSteps,social:{tools:[],execute:async()=>{t.mock.timers.tick(90000);return {ok:true}}}})
    const a=await run(2),b=await run(1)
    assert.equal(a.prefixHash,b.prefixHash)
    assert.equal(a.stopReason,'completed')
    assert.equal(a.usage.modelMs,4000)
    assert.equal(a.usage.waitMs,90000)
    assert.equal(roundMetrics(.97,a.usage.output,94000,a.usage.modelMs,a.usage.waitMs),'缓存命中率 97% · 模型 21.0 token/s · 含等待 90 秒')
    assert.match(roundMetrics(null,42,2000),/21.0 token/)
    assert.equal(b.stopReason,'tool_limit')
    const round={start:0,reason:'',steps:[],stopReason:b.stopReason}
    assert.equal(completionLabel(round),'已达到工具上限')
    assert.equal(completionLabel({...round,delivered:1}),'已送达，后续达到步数上限')
})
test('041 consecutive waits, badges and Beijing day boundary',()=>{
    const w={label:'等待新消息 · qq_wait_for_messages',durationMs:47000,body:'详情'}
    const list=foldWaits([w,w,w,{...w,status:'failed'},w])
    assert.equal(list.length,3)
    assert.equal(list[0]?.label,'等待新消息 × 3 · 累计 2 分 21 秒')
    assert.deepEqual(memoryBadges(true,true,false),['已置顶','核心'])
    assert.equal(dueLabel(Date.UTC(2026,11,22,16,30),Date.UTC(2026,11,22,15)),'明天 · 00:30')
})
test('041 Manager reports eight-step proactive cap without delivery',async t=>{
    const h=harness(t)
    const tools=['qq_social_state','qq_get_prompt','qq_get_my_recent_messages','qq_list_stickers']
    await h.run(i=>[[tools[Math.floor(i/2)]!]],'proactiveCheck')
    assert.equal(h.provider.calls.length,8)
    assert.equal(h.round().stopReason,'tool_limit')
    assert.ok(h.live().some(e=>e.label.startsWith('已达到工具上限')))
})
