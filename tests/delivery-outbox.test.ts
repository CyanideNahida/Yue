import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openDatabase} from '../src/db/open.js'
import {migrate} from '../src/db/migrate.js'
import {DeliveryOutbox,Rejected,listDeliveries,recoverInflightDeliveries,retryDelivery} from '../src/delivery/outbox.js'
import {evaluateCanSend,SlidingWindow,safeText,type Gate} from '../src/delivery/gate.js'

test('M4 delivery claim, conflict, failed-only payload retry, interrupted and ambiguous writes',async t=>{
    const db=openDatabase(':memory:')
    t.after(()=>db.close())
    migrate(db)
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('t','owner','qq',null,0)")
    const box=new DeliveryOutbox(db)
    const q={scope:'owner',threadId:'t',turnId:'turn',partNo:0,action:'message' as const,payload:{text:'原文'}}
    const id=box.enqueue(q),read=()=>listDeliveries(db,{channel:'qq',limit:1})[0]!
    assert.equal(box.enqueue(q),id)
    assert.throws(()=>box.enqueue({...q,payload:{}}))
    assert.equal(read().state,'pending')
    await box.send(id,async()=>{throw new Rejected()})
    assert.equal(read().state,'failed')
    let sends=0
    const sender=async(p:unknown)=>{sends++;assert.deepEqual(p,q.payload);return '123'}
    await box.send(id,sender)
    assert.equal(sends,0)
    await retryDelivery(db,id,sender)
    assert.equal(read().external_receipt,'123')
    assert.equal(read().state,'confirmed')
    await assert.rejects(retryDelivery(db,id,sender))
    const id2=box.enqueue({...q,partNo:1})
    const first=box.send(id2,async()=>{assert.equal(read().state,'sending');recoverInflightDeliveries(db)})
    await Promise.all([first,box.send(id2,sender)])
    assert.equal(read().state,'unknown')
    await assert.rejects(retryDelivery(db,id2,sender))
    await box.send(box.enqueue({...q,partNo:2}),async()=>{throw Error('timeout')})
    assert.equal(read().state,'unknown')
    assert.equal(sends,1)
})
test('M4 seven independent interlocks fail closed',()=>{
    const good:Gate={mode:'active',ownerExplicitlyEnabled:true,exclusiveLeaseHeld:true,legacyBridgeConfirmedStopped:true,
        legacyConsoleDetected:false,accountMatches:true,targetAllowed:true}
    assert.ok(evaluateCanSend(good).canSend)
    for(const key of Object.keys(good) as (keyof Gate)[]){
        const result=evaluateCanSend({...good,[key]:key==='mode'?'shadow':!good[key]})
        assert.equal(result.canSend,false)
        assert.equal(result.reasons.length,1)
    }
})
test('M4 sliding windows, rollback, secrets and group disclosure',()=>{
    let now=0
    const rate=new SlidingWindow(8,60,()=>now)
    const rollback=rate.reserve(8)!
    assert.equal(rate.reserve(),null)
    rollback()
    for(let i=0;i<7;i++){assert.ok(rate.reserve(8));now+=60000}
    assert.equal(rate.reserve(5),null)
    now=3600000
    assert.ok(rate.reserve(8))
    for(const v of ['sk-secretkey','api_key=abc','wsToken: xyz','a SECRET b','字'.repeat(501),'私人日记']) assert.ok(!safeText(v,['SECRET'],true))
    assert.ok(safeText('今晚见',[],true))
})
