import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {memory,temp} from './helpers.js'
import {qqDefaults,readConfig,patchConfig} from '../src/desktop/config.js'
import {Reserved2} from '../src/adapters/snowluma/reserved2.js'
import {recorder,type Round} from '../src/adapters/snowluma/live.js'
import {runChatTurn} from '../src/core/chat.js'
import {wakeText} from '../src/context/wake.js'
import {listModels} from '../src/gateway/client.js'
import {MockProvider,efforts} from '../src/gateway/providers.js'
import {one,rows} from '../src/domain/types.js'
import {DesktopService} from '../src/desktop/service.js'

const id='qq:private:123',minute=60000
function setup(t:TestContext,hour=8){
    const db=memory(t)
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('qq:private:123','owner','qq','123',0)")
    let now=Date.UTC(2026,11,20,hour-8),roll=0
    const c={...qqDefaults,enabled:true,ownerQQ:'123',allowPrivate:['123'],checkIntervalMaxMs:20*minute}
    const social=new Reserved2(db,0,()=>now,()=>roll)
    const notes:string[]=[]
    const tick=(mins:number,active=true,busy=false)=>{
        now+=mins*minute
        const reason=social.scheduled(c,active,busy,x=>notes.push(x))?.reason
        if(reason?.startsWith('proactiveCheck')) social.finish(id,true,reason,1,false,0,1)
        return reason
    }
    return {db,c,social,tick,notes,now:()=>now,roll:(x:number)=>roll=x}
}
test('active owner only, gap, daily quota, long wait and midnight reset',t=>{
    const {tick,c,notes,roll}=setup(t,14)
    c.maxPerDay=4
    tick(0)
    assert.equal(tick(20,false),undefined)
    assert.equal(tick(0),'proactiveCheck:cold')
    assert.equal(tick(20),undefined)
    assert.match(notes.at(-1)!,/冷却/)
    roll(.999)
    assert.equal(tick(60),undefined)
    assert.equal(tick(20),'proactiveCheck')
    assert.equal(tick(90),'proactiveCheck')
    assert.equal(tick(90),'proactiveCheck')
    assert.equal(tick(90),undefined)
    assert.match(notes.at(-1)!,/今日已满/)
    assert.equal(tick(210),undefined) // Midnight resets the quota, but the night roll still applies.
    assert.match(notes.at(-1)!,/本次未打扰/)
    roll(0)
    assert.equal(tick(20),'proactiveCheck:cold')
    c.allowPrivate=[]
    assert.equal(tick(120),undefined)
})
test('night weight, pending thought, busy and goodnight',t=>{
    const {tick,social,notes,roll,c}=setup(t,1)
    c.maxPerDay=8
    c.minGapMs=10*minute
    tick(0)
    tick(20)
    roll(.07)
    assert.equal(tick(20),undefined)
    assert.match(notes.at(-1)!,/6%/)
    social.pending(id,{category:'pendingThought',content:'海浪'})
    assert.equal(tick(20),'proactiveCheck')
    assert.equal(tick(20,true,true),undefined)
    social.sent(id,'晚安')
    assert.equal(tick(120),undefined)
    assert.match(notes.at(-1)!,/晚安/)
    assert.equal(tick(160),'proactiveCheck')
})
test('finite sleep wakes once independently of random proactive switch',t=>{
    const {tick,social,c}=setup(t)
    social.configure(id,{sleepMs:minute})
    tick(0)
    c.proactiveEnabled=false
    assert.equal(tick(1),'timeout')
    c.proactiveEnabled=true
    assert.equal(tick(0),undefined)
    social.finish(id,true,'timeout',0)
    const prompt=wakeText(Date.now(),true,{reason:'timeout',silentTimeouts:social.silent(id),只读前序:[],近期自己发言:[]},'[]',[],[])
    assert.match(prompt,/时间到了/)
    assert.match(prompt,/已经连续 1 次/)
    social.configure(id,{sleepMs:minute})
    social.sent(id,'晚安')
    assert.equal(tick(1),undefined)
})
test('23 Beijing, missing books only, private body never replayed, indexed or traced',async t=>{
    const {db,tick,now,c}=setup(t,22)
    tick(0)
    assert.equal(tick(60,false),undefined)
    assert.equal(tick(0),'diaryCheck:owner+self')
    c.proactiveEnabled=false
    assert.equal(tick(0),undefined)
    const secret='月下的私密段落',round:Round={start:now(),reason:'日记',steps:[]}
    const provider=new MockProvider(r=>r.step?{content:'两本写完了',reasoning_content:'安静收尾'}:{
        content:'',reasoning_content:'写日记',tool_calls:['owner','self'].map((book,i)=>({type:'function',id:book,
            function:{name:'diary_write',arguments:JSON.stringify({book,body:i?secret:'公开段落'})}}))})
    await runChatTurn(db,{threadId:id,principalId:'owner',target:'qq-reserved2',message:'[]',provider,asOf:now(),diaryCheck:true,
        wake:{reason:'diaryCheck:owner+self'},onStep:recorder(round,[])})
    assert.match(provider.calls[0]!.session,/:diary$/)
    assert.doesNotMatch(provider.calls[0]!.messages.at(-1)!.content,/qq_set_wake_config/)
    assert.equal(one(db,"select body from episodes where kind='private_diary'").body,secret)
    assert.match(provider.calls[0]!.messages.at(-1)!.content,/日记时间/)
    assert.equal(round.final,'两本写完了')
    assert.match(JSON.stringify(round),/私人日记内容已隐藏/)
    for(const value of [round,provider.calls,rows(db,'select * from messages'),rows(db,'select * from search_docs'),rows(db,'select * from kv')])
        assert.ok(!JSON.stringify(value).includes(secret))
    const restarted=new Reserved2(db,0,now)
    assert.equal(restarted.scheduled(c,true,false,()=>{}),undefined)
})
test('models HTTP, saved profile isolation, authentication, reasoning migration',async t=>{
    const key='credential-example'
    const server=createServer((req,res)=>{
        if(req.url!=='/v1/models'||req.headers.authorization!=='Bearer '+key) return res.writeHead(401).end(key)
        res.end(JSON.stringify({data:[{id:'z'},{id:'a'},{id:'z'},{id:key},{}]}))
    })
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
    t.after(()=>{server.closeAllConnections();server.close()})
    const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port+'/v1/'
    const provider='opencode-go',dir=temp(t)
    assert.deepEqual(efforts(provider,'deepseek-v4.1-flash'),['off','low','high','max'])
    assert.ok(efforts('openai-compatible','custom').includes('medium'))
    assert.equal(patchConfig(readConfig(dir),{reasoningEffort:'medium'}).reasoningEffort,'high')
    await assert.rejects(listModels({provider,baseUrl,apiKey:'wrong'}),{message:'AUTH'})
    const s=new DesktopService({dataDir:dir,smoke:true})
    try{
        await s.updateSettings({provider,baseUrl,apiKey:key})
        await s.updateSettings({provider:'deepseek'})
        assert.deepEqual(await s.fetchModels({provider,baseUrl,apiKey:'',clearApiKey:false}),['a','z'])
        await assert.rejects(s.fetchModels({provider,baseUrl:'https://example.org',apiKey:'',clearApiKey:false}),/KEY_ORIGIN_CHANGED/)
    }finally{await s.close()}
})
