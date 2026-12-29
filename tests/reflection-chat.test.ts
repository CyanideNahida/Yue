import test from 'node:test'
import assert from 'node:assert/strict'
import {memory,q,temp} from './helpers.js'
import {one,rows} from '../src/domain/types.js'
import {shanghai} from '../src/domain/time.js'
import {runDailyReflection,bootstrapHandoff} from '../src/reflection/daily.js'
import {MockProvider} from '../src/gateway/providers.js'
import {runChatTurn} from '../src/core/chat.js'
import {executeTool} from '../src/core/tools.js'
import {buildContext} from '../src/context/builder.js'

const input={...q(''),target:'desktop' as const,provider:new MockProvider(),message:'喝茶'}
test('tool roundtrip, isolation, receipt and complete turn boundary',async t=>{
    const db=memory(t)
    const provider=new MockProvider(r=>r.step?{content:'完成'}:{content:'',tool_calls:['shell','card_write'].map((name,i)=>({
        type:'function',id:String(i),function:{name,arguments:'{"body":"喝茶"}'}
    }))})
    const result=await runChatTurn(db,{...input,provider})
    assert.equal(result.usage.calls,2)
    assert.match(provider.calls[1]!.messages.at(-2)!.content,/TOOL_DENIED/)
    assert.equal(one(db,"select body from memory_cards where body='喝茶'").body,'喝茶')
    assert.equal(buildContext(db,input).turns[0]?.length,5)
    assert.throws(()=>executeTool(db,input,'diary_read',{scope:'other'}))
    assert.throws(()=>executeTool(db,{...input,principalId:'x'},'memory_search',{text:'茶'}))
    const receipt=await runChatTurn(db,{...input,autoCompact:true,backupDir:temp(t),config:{keepRecentTurns:1,softThreshold:1}})
    assert.equal(receipt.compression?.changed,true)
    assert.equal(buildContext(db,input).history[0]?.seq,6)
})
test('reflection once after 23:20, at most three, no delivery, bootstrap excludes private',async t=>{
    const db=memory(t),asOf=shanghai('2026-12-20','23:20')
    for(const message of ['喝茶','散步','买花','吃饭']) await runChatTurn(db,{...input,message,asOf})
    const source=rows(db,"select * from messages where role='user'")
    const background=new MockProvider(()=>({content:JSON.stringify({handoff:'刷新',facts:source.map((m,i)=>({
        speaker:'user',body:m.body,sourceMessageIds:[m.id],category:['今天新增','今天修正','明天要记得','今天新增'][i]
    }))})}))
    const opts={...input,background,asOf}
    assert.deepEqual(await runDailyReflection(db,{...opts,asOf:asOf-1}),[])
    assert.equal((await runDailyReflection(db,opts)).length,3)
    assert.equal((await runDailyReflection(db,opts)).length,0)
    assert.equal(one(db,'select count(*) n from deliveries').n,0)
    executeTool(db,{...opts,diaryCheck:true},'diary_write',{private:true,body:'私密段落'})
    await bootstrapHandoff(db,opts)
    assert.doesNotMatch(JSON.stringify(background.calls),/私密段落/)
    assert.equal(buildContext(db,opts).view.handoff,'【长期默契】\n【共同余温】\n刷新\n【待续约定】')
    assert.equal(one(db,"select count(*) n from usage_ledger where purpose='reflection'").n,2)
})
test('concurrent writer and over-limit tools fail closed',async t=>{
    const db=memory(t)
    const provider=new MockProvider(()=>({content:'',tool_calls:[{type:'function',id:'x',function:{name:'shell',arguments:'{}'}}]}))
    const first=runChatTurn(db,{...input,provider,maxToolSteps:0})
    await assert.rejects(runChatTurn(db,input),/WRITER_BUSY/)
    await assert.rejects(first,/TOOL_LIMIT/)
    assert.equal((await runChatTurn(db,input)).reply,'收到。')
    assert.equal(buildContext(db,input).turns.length,1)
})
test('private tool arguments never replay in history or model continuations',async t=>{
    const db=memory(t)
    const provider=new MockProvider(r=>r.step?{content:'已写'}:{content:'',tool_calls:[{type:'function',id:'d',
        function:{name:'diary_write',arguments:JSON.stringify({private:true,body:'仅私人可见'})}}]})
    await runChatTurn(db,{...input,provider})
    assert.equal(one(db,"select body from episodes where kind='private_diary'").body,undefined)
    assert.doesNotMatch(JSON.stringify([provider.calls,buildContext(db,input)]),/仅私人可见/)
})
