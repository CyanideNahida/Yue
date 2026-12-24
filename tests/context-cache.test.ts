import test from 'node:test'
import assert from 'node:assert/strict'
import {importLegacy} from '../src/import/run.js'
import {openDatabase} from '../src/db/open.js'
import {one} from '../src/domain/types.js'
import {bootstrapHandoff} from '../src/reflection/daily.js'
import {MockProvider} from '../src/gateway/providers.js'
import {memory,q,temp,opts} from './helpers.js'
import {buildContext,inspectContext} from '../src/context/builder.js'
import {budget,estimateTokens} from '../src/context/budget.js'
import {executeTool} from '../src/core/tools.js'
import {insertCard} from '../src/memory/repository.js'
const input={...q(''),target:'desktop' as const,input:'海边'}
test('frozen snapshot, dynamic tail, permission checks',t=>{
    const db=memory(t),a=buildContext(db,input)
    insertCard(db,{id:'new',scope:'s',createdAt:1,body:'后加入',kind:'fact'})
    executeTool(db,{...input,diaryCheck:true},'diary_write',{private:true,body:'隐私内容'})
    executeTool(db,input,'diary_write',{private:false,body:'公开内容'})
    const b=buildContext(db,{...input,asOf:86400000})
    assert.deepEqual(a.prefix,b.prefix)
    assert.deepEqual(a.view.snapshot,b.view.snapshot)
    assert.deepEqual(b.view.segments.map(s=>s.kind),['persona','rules','snapshot','handoff'])
    assert.match(b.tailNote,/公开内容/)
    assert.doesNotMatch(JSON.stringify(b),/隐私内容/)
    assert.match(JSON.stringify(b.prefix),/海边漫步/)
    assert.doesNotMatch(b.tailNote,/海边漫步/)
    assert.equal(a.view.prefixHash,b.view.prefixHash)
    assert.throws(()=>inspectContext(db,{...input,principalId:'other'}),/ACCESS_DENIED/)
})
test('budget reserves, mixed text and threshold bounds',()=>{
    assert.equal(estimateTokens('abcd中文'),3)
    assert.equal(budget().keepRecentTurns,16)
    assert.equal(budget({softThreshold:700000}).soft,700000)
    assert.deepEqual(budget({contextWindow:1000,outputReserve:10,toolReserve:30,safetyReserve:60}),{usable:900,soft:675,hard:828,keepRecentTurns:16})
})
test('M1 archive bootstrap is thread-scoped, canon contains no filesystem metadata',async t=>{
    const options=opts(temp(t))
    await importLegacy(options)
    const db=openDatabase(options.databasePath)
    try {
    const provider=new MockProvider()
    const base={principalId:'owner',threadId:'desktop',target:'desktop' as const,asOf:Date.UTC(2030,0,1),provider}
    const c=buildContext(db,base)
    assert.match(c.prefix[0]!.content,/合成身份/)
    assert.doesNotMatch(c.prefix[0]!.content,/_comment|"dir"|Yue-diary/)
    const m=one(db,'select * from messages order by occurred_at desc,seq desc limit 1')
    await bootstrapHandoff(db,base)
    assert.ok(!JSON.stringify(provider.calls[0]).includes(m.id))
    await bootstrapHandoff(db,{...base,threadId:m.thread_id,target:'qq-reserved2'})
    assert.ok(JSON.stringify(provider.calls[1]).includes(m.id))
    assert.equal(one(db,'pragma user_version').user_version,1)
    } finally {db.close()}
})
