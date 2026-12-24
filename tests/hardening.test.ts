import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {cpSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {memory,temp,opts} from './helpers.js'
import {one,rows} from '../src/domain/types.js'
import {ruleView} from '../src/domain/rules.js'
import {collectSecrets} from '../src/domain/sensitive.js'
import {completeTurns,recoverChat} from '../src/context/builder.js'
import {wakeText} from '../src/context/wake.js'
import {runChatTurn} from '../src/core/chat.js'
import {executeTool} from '../src/core/tools.js'
import {MockProvider} from '../src/gateway/providers.js'
import {Reserved2} from '../src/adapters/snowluma/reserved2.js'
import {detectLegacy,diaryStatus,Manager} from '../src/adapters/snowluma/manager.js'
import {OneBotSocket} from '../src/adapters/snowluma/client.js'
import {plan} from '../src/adapters/snowluma/protocol.js'
import {DeliveryOutbox} from '../src/delivery/outbox.js'
import {DesktopService} from '../src/desktop/service.js'
import {readConfig,qqDefaults,patchConfig} from '../src/desktop/config.js'
import {scheduleMaintenance} from '../src/reflection/maintenance.js'
import {inspectCustom,customDimensions} from '../src/media/image.js'

const id='qq:private:77',start=Date.UTC(2026,11,21,4)
const config={...qqDefaults,enabled:true,ownerQQ:'77',allowPrivate:['77'],proactiveEnabled:false,maxPerDay:1}
function setup(t:TestContext){
    const db=memory(t)
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('qq:private:77','owner','qq','qq:private:77',0)")
    let now=start,n=0
    const social=new Reserved2(db,1,()=>now)
    const push=(text='你好')=>social.receive(id,{msgId:String(++n),sourceKey:String(n),speaker:'77',at:false,poke:false,text},true)
    return {db,social,push,advance:(ms:number)=>now+=ms,tick:()=>social.scheduled(config,true,false,()=>{})?.reason}
}
test('snapshot stays frozen across arrivals, cursor cannot cross unshown data',t=>{
    const {social:s,push,advance}=setup(t)
    s.configure(id,{private:false,atMention:false,poke:false,nameMention:false})
    push()
    advance(1)
    const job=s.take()!
    push()
    assert.ok(Object.isFrozen(job)&&Object.isFrozen(job.batch)&&Object.isFrozen(job.batch[0]))
    assert.deepEqual([job.readThroughSeq,job.partial,job.batch.length],[1,false,1])
    assert.throws(()=>s.mark(id,2),/READ_GAP/)
    assert.throws(()=>s.unread(id,1,2),/READ_GAP/)
    push()
    assert.equal(s.unread(id,1,1).partial,true)
    push()
    assert.equal(s.unread(id,2,2).readThroughSeq,4)
    s.mark(id,4)
    assert.throws(()=>s.unread(id,1,3))
})
test('sleep checks observation, speech reset, explicit farewell and fallback repair on reload',t=>{
    const {db,social:s,push,advance}=setup(t)
    push();s.unread(id)
    assert.throws(()=>s.mark(id),/90000/)
    assert.throws(()=>s.configure(id,{mode:'diving'}),/90000/)
    advance(90000)
    s.configure(id,{mode:'diving'})
    s.sent(id,'等等')
    assert.throws(()=>s.mark(id),/90000/)
    push('先走了');s.unread(id);s.mark(id)
    db.exec("update kv set value_json=replace(value_json,'\"private\":true','\"private\":false') where key='qq.social_v2'")
    const reload=new Reserved2(db)
    reload.scheduled(config,true,false,()=>{})
    assert.match(one(db,"select value_json from kv where key='qq.social_v2'").value_json,/"private":true/)
})
test('alarms independent of random checks, bounded repeats and stale grace',t=>{
    const {social:s,advance,tick}=setup(t)
    const alarm=()=>s.configure(id,{sleepMs:60000})
    alarm();advance(60000);assert.equal(tick(),'timeout')
    alarm();advance(60000);assert.equal(tick(),undefined)
    alarm();advance(6000000);assert.equal(tick(),undefined)
    assert.equal(s.state(id).sleepUntil,0)
    const prompt=wakeText(start,true,{reason:'proactiveCheck:cold',只读前序:[],近期自己发言:[]},'[]',[],[])
    assert.doesNotMatch(prompt,/必须开口|默认开口/)
})
test('zero-delivery exponential retry bounded, partial delivery never retried',t=>{
    const {social:s,push,advance}=setup(t)
    push();advance(1)
    for(const ms of [5000,10000,20000]){
        assert.ok(s.take());s.finish(id,false,'message',0,true)
        advance(ms-1);assert.equal(s.take(),undefined);advance(1)
    }
    assert.ok(s.take());s.finish(id,false,'message',0,true)
    advance(65000);assert.equal(s.take(),undefined)
    push();advance(1);assert.ok(s.take());s.finish(id,true,'message',1,true)
    advance(65000);assert.equal(s.take(),undefined)
})
test('startup clears legacy locks and isolates incomplete tool groups',async t=>{
    const {db}=setup(t)
    const provider=new MockProvider(()=>{
        const lock=JSON.parse(one(db,"select value_json from kv where key='chat.writer.t'").value_json)
        assert.ok(lock.timestamp&&lock.instanceId)
        return {content:'ok'}
    })
    const q={principalId:'p',threadId:'t',target:'desktop' as const,asOf:start,provider,message:'hi'}
    const first=await runChatTurn(db,q)
    db.prepare("update messages set metadata_json=? where turn_id=? and role='assistant'").run('{"tool_calls":[{"id":"x"}]}',first.turnId)
    const second=await runChatTurn(db,q)
    db.exec("insert into kv values('owner','chat.writer.qq:private:77','1',1,0),('s','chat.writer.desktop:main','1',1,0)")
    recoverChat(db)
    assert.equal(one(db,"select count(*) n from kv where key glob 'chat.writer.*'").n,0)
    const history=rows(db,'select * from messages order by seq')
    assert.ok(JSON.parse(history[0]!.metadata_json).interrupted)
    assert.deepEqual(completeTurns(history).map(turn=>turn[0]?.turn_id),[second.turnId])
})
test('owner identity persists, explicit reset required, atomic media swap rejects invalid candidates',async t=>{
    t.after(()=>s.close())
    const dataDir=temp(t),s=new DesktopService({dataDir,smoke:true})
    assert.equal(s.getSettings().qq.ownerQQ,'100000001')
    await s.updateQqConfig({ownerQQ:'77'})
    await assert.rejects(s.updateQqConfig({ownerQQ:'88'}),/OWNER_QQ_BOUND/)
    await s.pickCustomMedia('chat-bg','assets/icon.png')
    const first=readConfig(dataDir).chatBg
    await s.pickCustomMedia('chat-bg','assets/icon.png')
    const second=readConfig(dataDir).chatBg
    assert.notEqual(first,second)
    const path=join(dataDir,'broken.png')
    writeFileSync(path,readFileSync('assets/icon.png').subarray(0,30))
    await assert.rejects(s.pickCustomMedia('chat-bg',path))
    assert.equal(readConfig(dataDir).chatBg,second)
    for(const [w,h] of [[0,4],[20001,1],[15000,15000]] as const) assert.throws(()=>customDimensions(w,h))
    for(const ext of ['gif','jpg','webp','bmp']) assert.throws(()=>inspectCustom(Buffer.alloc(30),ext))
})
test('delivery receipts, poke binding, mandatory port floor and WS error separation',async t=>{
    const {db}=setup(t),out=new DeliveryOutbox(db)
    for(const action of ['message','poke'] as const){
        const key=out.enqueue({scope:'owner',threadId:id,turnId:action,partNo:0,action,payload:{}})
        assert.equal((await out.send(key,async()=>{})).state,action==='poke'?'confirmed':'unknown')
    }
    assert.deepEqual(plan('qq_send_poke',{},[],()=>[],id),[{poke:true,speaker:'77'}])
    assert.throws(()=>plan('qq_send_poke',{},[],()=>[],'qq:group:77'))
    for(const active of [3100,4999]){
        const ports:number[]=[]
        assert.ok(await detectLegacy(4999,async port=>{ports.push(port);return port===active}))
        assert.deepEqual(ports,[3100,4999])
    }
    const socket={close(){}} as WebSocket
    const ws=new OneBotSocket(config,()=>{throw Error('secret')},()=>socket)
    t.after(()=>ws.stop())
    ws.start()
    socket.onmessage!({data:'{'} as MessageEvent)
    assert.equal(ws.status().eventError,'WS_INVALID_JSON')
    socket.onmessage!({data:'{}'} as MessageEvent)
    assert.equal(ws.status().eventError,'WS_HANDLER_FAILED')
})
test('secrets from inactive profiles and session removed before recording or notifying',async t=>{
    const {db}=setup(t),events:unknown[]=[]
    const c=patchConfig(patchConfig(readConfig(temp(t)),{apiKey:'inactive-secret'}),{provider:'deepseek',apiKey:'active-secret'})
    const keys=collectSecrets({...c,qq:{...config,httpToken:'http-secret',wsToken:'ws-secret'}},['session-secret'])
    assert.equal(keys.length,5)
    const m=new Manager(db,{...config,enabled:false},()=>({provider:new MockProvider()}),()=>keys,undefined,'',e=>events.push(e))
    t.after(()=>m.close())
    m.maintenanceNote(keys.join(' '))
    m['event']({post_type:'message',user_id:77,message_id:1,raw_message:keys.join(' ')})
    const dump=JSON.stringify([rows(db,'select * from kv'),events,m.getQqLive()])
    for(const key of keys) assert.ok(!dump.includes(key))
    assert.match(dump,/chat-update/)
})
test('two-book status, restricted writes, runtime-only model and path views',t=>{
    const {db}=setup(t)
    const q={principalId:'owner',threadId:id,asOf:start}
    const raw='{{model}} {"diary":{"dir":"qq-diary","ownerFile":"Yue-diary.md","selfFile":"Yue-diary-private.md","rule":"保留"}}'
    assert.equal(ruleView(raw,'$&'),'$& {"diary":{"rule":"保留"}}')
    for(const name of ['diary_write','memory_append','memory_write']) for(const body of '认记挡守')
        assert.throws(()=>executeTool(db,q,name,{body}),/FORBIDDEN/)
    for(const a of [{private:true},{book:'self'},{book:'other'}]) assert.throws(()=>executeTool(db,q,'diary_write',{body:'秘密',...a}))
    assert.equal(diaryStatus(db,start),'未写入，待补写')
    executeTool(db,{...q,diaryCheck:true},'diary_write',{book:'self',body:'仅自己'})
    assert.equal(diaryStatus(db,start),'仅写自留本，待补写')
    executeTool(db,q,'diary_write',{body:'分享'})
    assert.equal(diaryStatus(db,start),'公开本与自留本已写')
})
test('boot diary retry is delayed and bounded',async t=>{
    const {db}=setup(t)
    let now=start
    db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values('y','owner',?,'qq','user','y','昨天好',?,?)").run(id,start-86400000,start-86400000)
    db.prepare("insert into kv values('owner',?,'true',1,?)").run('reflection.'+id+'.2026-12-20',start)
    const provider=new MockProvider(()=>({content:'没写'}))
    const job=scheduleMaintenance(db,()=>({enabled:true,ownerQQ:'77',models:()=>({principalId:'owner',threadId:id,target:'qq-reserved2' as const,asOf:now,provider})}),fn=>fn(),()=>now)
    t.after(()=>job.close())
    await new Promise<void>(resolve=>setImmediate(resolve))
    now+=90000;await job.tick();await job.tick()
    assert.equal(provider.calls.length,1)
    for(const minutes of [1,5,15,30,60,90]){now+=minutes*60000;await job.tick()}
    assert.equal(provider.calls.length,6)
})
test('desktop staging mounts four rules, archives two and binds predecessor',async t=>{
    t.after(()=>s.close())
    const dataDir=temp(t),sourceRoot=join(dataDir,'input'),s=new DesktopService({dataDir,smoke:true})
    cpSync(opts(dataDir).sourceRoot,sourceRoot,{recursive:true})
    for(const file of ['archive/2026-08.jsonl','candidates.jsonl']){
        const path=join(sourceRoot,'state/memory',file)
        writeFileSync(path,readFileSync(path,'utf8').replaceAll('"dm"','"private:100000001"'))
    }
    const presets=join(sourceRoot,'plugins/qq-agent-presets/presets')
    mkdirSync(presets,{recursive:true})
    for(const name of ['qq-chat','qq-chat-v2']) writeFileSync(join(presets,name+'.patch.yml'),'- id: persona\n  prefix: |-\n    {{model}}\n')
    writeFileSync(join(sourceRoot,'RULES.md'),'参考')
    mkdirSync(join(sourceRoot,'src'))
    writeFileSync(join(sourceRoot,'src/bridge.js'),['antiAiLine','styleBanLine','noOpsLine','proactiveLine'].map(k=>'const '+k+' = "提醒";').join('\n'))
    const result=await s.importLegacy({sourceRoot,dryRun:true})
    assert.ok(result.dataImport.semantic_pass&&result.ruleSync.predecessorBound&&result.ruleSync.complete)
    assert.deepEqual([result.ruleSync.sealed.length,result.ruleSync.runtime.length,result.ruleSync.archived.length],[6,4,2])
})

import {backgroundLoader} from '../src/desktop/renderer/background.js'
test('failed or superseded background decode leaves the working selection intact',async()=>{
    const applied:(string|null)[]=[]
    let release=()=>{},failed=0
    const load=backgroundLoader(url=>applied.push(url),()=>failed++,async url=>{
        if(url==='bad') throw Error()
        if(url==='slow') await new Promise<void>(resolve=>release=resolve)
    })
    await load('good');await load('bad')
    const slow=load('slow')
    await load(null);release();await slow
    assert.deepEqual(applied,['good',null])
    assert.equal(failed,1)
})
test('desktop suppresses SSE reasoning and content arriving before a rejected private tool call',async t=>{
    t.after(()=>{globalThis.fetch=original;return service.close()})
    const service=new DesktopService({smoke:true,dataDir:temp(t)}),original=globalThis.fetch
    const secret='PRIVATE_SSE_SENTINEL'
    let step=0,output=''
    globalThis.fetch=async()=>{
        const deltas=step++?[{content:'完成'}]:[{reasoning_content:secret,content:secret},
            {tool_calls:[{index:0,id:'a',function:{name:'diary_write',arguments:JSON.stringify({private:true,body:secret})}}]}]
        return new Response(deltas.map(delta=>'data: '+JSON.stringify({choices:[{delta}]})+'\n\n').join('')+'data: [DONE]\n\n')
    }
    const push=(v:string)=>{output+=v}
    await service.sendChat({text:'你好',onDelta:push,onReasoning:push})
    assert.equal(output,'完成')
    assert.ok(!JSON.stringify(service.getHistory()).includes(secret))
})
