import test from 'node:test'
import assert from 'node:assert/strict'
import {setup,id} from './qq-harness.js'
import {temp} from './helpers.js'
import {compact,type CompactStage} from '../src/compression/compact.js'
import {runChatTurn} from '../src/core/chat.js'
import {MockProvider,providers} from '../src/gateway/providers.js'
import {createProvider,GatewayError} from '../src/gateway/client.js'
import {DesktopService} from '../src/desktop/service.js'
import type {LiveCompaction} from '../src/desktop/api.js'

const phases=['backup','extracting','summarizing','reviewing','committing']
const timeout=new MockProvider(()=>{throw new GatewayError('TIMEOUT')})
test('054 QQ shares the raw prefix and session, isolates observers and reports terminal stages',async t=>{
    const {db}=setup(t)
    db.prepare("insert into threads values(?,'owner','qq',?,0)").run(id,id)
    const input={principalId:'owner',threadId:id,target:'qq-reserved2' as const,asOf:Date.now(),provider:new MockProvider(),
        backupDir:temp(t),config:{keepRecentTurns:1},message:'今天喝茶',social:{tools:[],execute:async()=>({ok:true})}}
    await runChatTurn(db,input)
    await runChatTurn(db,input)
    const stages:CompactStage[]=[]
    const onProgress=(stage:CompactStage)=>{stages.push(stage);throw Error('observer')}
    await assert.rejects(compact(db,{...input,background:timeout,onProgress}),/TIMEOUT/)
    assert.deepEqual(stages.map(s=>s.phase),['backup','extracting','failed'])
    assert.equal(stages.at(-1)?.code,'TIMEOUT')
    stages.length=0
    const background=new MockProvider()
    const result=await compact(db,{...input,background,onProgress})
    assert.ok('jobId' in result)
    assert.deepEqual(stages.map(s=>s.phase),[...phases,'done'])
    assert.ok(stages.every(s=>s.beforeTokens&&s.beforeTokens===stages[0]?.beforeTokens))
    assert.ok(stages.at(-1)?.afterTokens)
    assert.deepEqual(stages.slice(1,4).map(s=>[s.step,s.totalSteps]),[[1,3],[2,3],[3,3]])
    assert.equal(background.calls.length,3)
    for(const r of background.calls){
        assert.equal(r.reasoningEffort,'off')
        assert.equal(r.timeoutMs,180000)
        assert.equal(r.session,id+':compact:'+result.jobId)
        assert.deepEqual(r.messages.map(m=>m.role),['system','user'])
        assert.deepEqual(r.messages[0],background.calls[0]!.messages[0])
        assert.match(r.messages[0]!.content,/^以下是需要整理的历史对话原文.*\n.*今天喝茶/)
    }
})

test('054 wire effort honors off or falls back to low then configured effort',async t=>{
    const sent:string[]=[]
    const preset=providers['openai-compatible']
    const original=preset.reasoningEfforts
    t.after(()=>{preset.reasoningEfforts=original})
    async function send(provider:'opencode-go'|'openai-compatible'){
        const client=createProvider({provider,reasoningEffort:'medium',...(provider==='opencode-go'?{}:{baseUrl:'https://mock.invalid',model:'test'})},
            async(_,init)=>{
                sent.push(JSON.parse(String(init?.body)).reasoning_effort)
                return Response.json({choices:[{message:{content:'ok'}}]})
            })
        await client.complete({purpose:'compression',session:'test',requestId:'test',step:0,messages:[],reasoningEffort:'off'})
    }
    await send('opencode-go')
    Object.assign(preset,{reasoningEfforts:['low','medium','high']})
    await send('openai-compatible')
    Object.assign(preset,{reasoningEfforts:['medium','high']})
    await send('openai-compatible')
    assert.deepEqual(sent,['off','low','medium'])
})

for(const auto of [true,false]) for(const fail of [false,true]){
    test('054 DesktopService '+(auto?'automatic QQ':'manual')+(fail?' failure':' success'),async t=>{
        const seen:LiveCompaction[]=[],labels:string[]=[]
        t.after(()=>service.close())
        const service=new DesktopService({dataDir:temp(t),smoke:true,onLive:e=>{
            if(e.kind==='round') labels.push(e.label)
            if(e.kind==='chat-update'){
                const stage=service.getQqLive().context.compaction
                if(stage?.active) seen.push(stage)
            }
        }})
        const manager=service['qq']
        Object.assign(service['config'],{provider:'mock',keepRecentTurns:1,softCompactTokens:1,autoCompact:false})
        const models=service['models']()
        Object.assign(service,{models:()=>({...models,background:fail?timeout:new MockProvider()})})
        Object.assign(manager,{mode:'active',gate:()=>({canSend:true}),dispatch:async()=>{throw Error('unexpected delivery')}})
        const turn=()=>manager['turn'](id,[],manager['epoch'],'timeout')
        await turn()
        service['config'].autoCompact=auto
        await turn()
        if(!auto){
            if(fail) await assert.rejects(service.triggerCompact(),/TIMEOUT/)
            else assert.ok((await service.triggerCompact()).changed)
        }
        assert.deepEqual(seen.map(s=>s.phase),fail?phases.slice(0,2):phases)
        assert.equal(new Set(seen.map(s=>s.startedAt)).size,1)
        if(auto) assert.ok(labels.includes('正在整理记忆 · 提取事实 (1/3)'))
        const live=service.getQqLive()
        assert.equal(live.context.compaction,undefined)
        const notes=live.activities.filter(e=>e.kind==='maintenance')
        assert.equal(notes.length,1)
        assert.match(notes[0]!.label,fail?/整理记忆超时，15 分钟后自动重试/:/^已整理记忆（.+ → .+）$/)
    })
}
