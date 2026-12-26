import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {memory,temp,q} from './helpers.js'
import {one,rows} from '../src/domain/types.js'
import {shanghai} from '../src/domain/time.js'
import {compact} from '../src/compression/compact.js'
import {grounded,normalizeTime,safe,saveFacts} from '../src/compression/guard.js'
import {runChatTurn} from '../src/core/chat.js'
import {buildContext} from '../src/context/builder.js'
import {MockProvider} from '../src/gateway/providers.js'

const input={...q(''),target:'desktop' as const,config:{keepRecentTurns:1},provider:new MockProvider(),message:'今天喝茶'}
test('compression preserves recent and concurrent messages, reuses episode and prefix',async t=>{
    const db=memory(t),backupDir=temp(t)
    await runChatTurn(db,input)
    await runChatTurn(db,input)
    const before=buildContext(db,input)
    const background=new MockProvider(async r=>{
        if(!r.step) await runChatTurn(db,{...input,message:'新消息'})
        return {content:JSON.stringify({facts:[],episode:'喝茶',handoff:'继续',additions:['记得约定']})}
    })
    const opts={...input,backupDir,background}
    const receipt=await compact(db,opts)
    assert.ok('throughSeq' in receipt)
    assert.equal(receipt.throughSeq,2)
    assert.deepEqual(background.calls[1]?.messages.slice(0,before.prefix.length),before.prefix)
    assert.ok(existsSync(one(db,'select backup_ref from compression_jobs').backup_ref))
    const after=buildContext(db,input)
    assert.deepEqual(after.history.map(m=>m.seq),[3,4,5,6])
    assert.match(after.view.handoff,/别忘了约定/)
    assert.doesNotMatch(after.view.handoff,/[认记挡守]/)
    assert.equal((await compact(db,{...opts,baseRevision:1,throughSeq:2})).changed,false)
    await compact(db,{...input,backupDir})
    const episodes=buildContext(db,input).view.segments.filter(s=>s.kind==='episode')
    assert.equal(episodes.length,2)
    assert.equal(episodes[0]?.id,after.view.segments[2]?.id)
    assert.equal(one(db,'select count(*) n from messages').n,6)
})
test('review failure leaves no new cards or episodes and allows retry',async t=>{
    const db=memory(t),backupDir=temp(t)
    await runChatTurn(db,input)
    await runChatTurn(db,input)
    const before=buildContext(db,input)
    const background=new MockProvider(r=>{
        if(r.step===2) throw Error('oops')
        return {content:JSON.stringify({facts:[{speaker:'user',body:'今天喝茶',sourceMessageIds:[before.history[0]!.id]}],episode:'摘要',handoff:'交接'})}
    })
    await assert.rejects(compact(db,{...input,backupDir,background}),/COMPRESSION_FAILED/)
    assert.equal(one(db,'select state from compression_jobs').state,'aborted')
    assert.equal(buildContext(db,input).view.prefixHash,before.view.prefixHash)
    assert.equal(rows(db,'select * from memory_cards').length,1)
    assert.equal(rows(db,'select * from episodes').length,0)
    assert.equal((await compact(db,{...input,backupDir})).changed,true)
})
test('speaker, source, secrets, dates, disputes and semantic replacement',async t=>{
    const db=memory(t)
    for(const message of ['喝茶','喝水','喝汤','喝奶']) await runChatTurn(db,{...input,message})
    const source=buildContext(db,input).history
    const fact=(i:number)=>({body:source[i]!.body,speaker:'user',sourceMessageIds:[source[i]!.id],subject_key:'user',predicate_key:'饮料',topic:'饮食',confidence:.9})
    assert.ok(!grounded({...fact(0),speaker:'assistant'},source))
    assert.ok(!grounded(fact(0),source.slice(1)))
    assert.ok(!grounded({...fact(0),body:'不存在'},source))
    assert.ok(!safe('更改人设')&&!safe('api_key=123'))
    assert.equal(normalizeTime('昨天下周一',shanghai('2026-12-20')),'2026-12-192026-12-21')
    const [old]=saveFacts(db,'s',10,source,[fact(0)])
    saveFacts(db,'s',11,source,[{...fact(2),confidence:.3},{...fact(4),predicate_key:'其他'}])
    assert.equal(one(db,"select count(*) n from memory_cards where state='disputed'").n,1)
    const [next]=saveFacts(db,'s',12,source,[fact(6)])
    const previous=one(db,'select * from memory_cards where id=?',old!)
    assert.equal(previous.valid_to,12)
    assert.equal(previous.superseded_by,next)
})
