import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {mkdirSync,readFileSync,symlinkSync,writeFileSync} from 'node:fs'
import {temp,memory} from './helpers.js'
import {MockProvider} from '../src/gateway/providers.js'
import {runDailyReflection,scheduleDailyReflection} from '../src/reflection/daily.js'
import {shanghai} from '../src/domain/time.js'
import {runChatTurn} from '../src/core/chat.js'
import {DeliveryOutbox,Rejected} from '../src/delivery/outbox.js'
import {choices,syncMedia,resolveImage} from '../src/import/media.js'
import {getUsageSummary,recordUsage} from '../src/gateway/usage.js'
import {one} from '../src/domain/types.js'

function setup(t:TestContext){
    const db=memory(t)
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('desktop:main','owner','desktop',null,0),('qq:private:99','owner','qq','qq:private:99',0)")
    const q={principalId:'owner',threadId:'desktop:main',target:'desktop' as const,provider:new MockProvider(),ownerQQ:'99',asOf:shanghai('2026-12-20','23:19')}
    return {db,q}
}
for(const scenario of ['on time','late','manual','backoff']){
    test('Wave2 Shanghai scheduler / '+scenario,async t=>{
        const {db,q}=setup(t)
        let now=q.asOf
        await runChatTurn(db,{...q,message:'桌面对话'})
        const threadId='qq:private:99'
        const {turnId}=await runChatTurn(db,{...q,threadId,target:'qq-reserved2',message:'[{"text":"今天去看海","extra":"NOT_TEXT"}]',provider:new MockProvider(()=>({content:''}))})
        const out=new DeliveryOutbox(db)
        for(const [partNo,text] of ['CONFIRMED_TEXT','FAILED_TEXT','UNKNOWN_TEXT'].entries()){
            const id=out.enqueue({scope:'owner',threadId,turnId,partNo,action:'message',payload:{text}})
            await out.send(id,async()=>{if(partNo===1) throw new Rejected();if(partNo===2) throw Error();return '123'})
        }
        const background=new MockProvider(r=>{
            if(scenario==='backoff') throw Error()
            if(r.session!==threadId) return {content:'{"facts":[]}'}
            const input=r.messages[0]!.content!
            const source=JSON.parse(input.slice(input.indexOf('{"categories"'))).source
            return {content:JSON.stringify({facts:[{speaker:'assistant',sourceMessageIds:[source[1].id],body:'CONFIRMED_TEXT',category:'今天新增'}]})}
        })
        if(scenario==='manual') await runDailyReflection(db,{...q,background,force:true})
        if(scenario==='late') now+=120000
        let job=Promise.resolve()
        const start=()=>scheduleDailyReflection(db,()=>({...q,background}),fn=>job=fn(),()=>now)
        const timer=start()
        t.after(()=>timer.close())
        await job
        if(scenario!=='late'){
            assert.equal(background.calls.length,scenario==='manual'?1:0)
            now+=60000
            await timer.tick()
        }
        await timer.tick()
        assert.equal(background.calls.length,2)
        timer.close()
        const again=start()
        t.after(()=>again.close())
        await job
        assert.equal(background.calls.length,2)
        if(scenario==='backoff'){
            for(const delta of [60000,300000,600000]){now+=delta;await again.tick()}
            assert.equal(background.calls.length,6)
        }else{
            const calls=JSON.stringify(background.calls)
            assert.match(calls,/CONFIRMED_TEXT/)
            assert.doesNotMatch(calls,/FAILED_TEXT|UNKNOWN_TEXT|NOT_TEXT/)
            assert.equal(one(db,"select count(*) n from memory_cards where body='CONFIRMED_TEXT'").n,1)
        }
    })
}
test('Wave2 media rejects traversal, links, UNC, oversize, aliases, substitution and cross-scope',async t=>{
    const {db}=setup(t),dir=temp(t),src=join(dir,'source'),destination=join(dir,'media')
    mkdirSync(src)
    const png=readFileSync('fixtures/synthetic/旧 桥/图 库/图.png')
    writeFileSync(join(src,'ok.png'),png)
    writeFileSync(join(src,'fake.jpg'),png)
    writeFileSync(join(src,'huge.png'),Buffer.alloc(10*1024*1024+1))
    symlinkSync(resolve(src),join(src,'jump'),'junction')
    for(const [i,file] of ['ok.png','ok.png','missing.png','fake.jpg','huge.png','jump/ok.png','../ok.png','\\\\server\\x.png',resolve(src,'ok.png')].entries())
        db.prepare("insert into stickers(id,scope,source,relative_path,availability) values(?,'owner','local',?,'unverified')").run(String(i),file)
    assert.deepEqual(syncMedia(db,src,{destination}),{available:1,duplicate:1,missing:1,rejected:6,remote:0})
    const [s]=choices(db,'owner')
    const p={stickerId:s!.id,expectedHash:s!.expectedHash}
    assert.throws(()=>resolveImage(db,'s',destination,p))
    assert.throws(()=>resolveImage(db,'owner',destination,{...p,expectedHash:'wrong'}))
    writeFileSync(join(destination,s!.path),Buffer.from('bad'))
    assert.throws(()=>resolveImage(db,'owner',destination,p))
    const out=new DeliveryOutbox(db)
    const key=out.enqueue({scope:'owner',threadId:'qq:private:99',turnId:'a',partNo:0,action:'sticker',payload:p})
    await out.send(key,async()=>{throw Error()})
    assert.equal(choices(db,'owner').length,0)
})
test('Wave2 cache reporting distinguishes no sample and measured zero',t=>{
    const db=memory(t)
    const e={scope:'s',threadId:'t',provider:'mock',model:'mock',requestId:'r',turnId:'1',step:0,attempt:0,purpose:'chat' as const,at:1}
    recordUsage(db,{...e,usage:{prompt_tokens:100}})
    assert.equal(getUsageSummary(db,{scope:'s'}).cacheHitRate,null)
    recordUsage(db,{...e,step:1,requestId:'r2',usage:{prompt_tokens:100,cached_tokens:0}})
    assert.equal(getUsageSummary(db,{scope:'s'}).cacheHitRate,0)
})
