import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {existsSync,readFileSync,readdirSync,writeFileSync} from 'node:fs'
import {gzipSync,gunzipSync} from 'node:zlib'
import {memory,temp,q} from './helpers.js'
import {harness,setup,id,send} from './qq-harness.js'
import {Reserved2} from '../src/adapters/snowluma/reserved2.js'
import {validateSession,PreflightError} from '../src/adapters/snowluma/protocol.js'
import {conversation} from '../src/context/wake.js'
import {one,rows} from '../src/domain/types.js'
import {buildContext} from '../src/context/builder.js'
import {compact} from '../src/compression/compact.js'
import {MockProvider} from '../src/gateway/providers.js'
import {runChatTurn} from '../src/core/chat.js'
import {executeTool,addEpisode} from '../src/core/tools.js'
import {saveFacts} from '../src/compression/guard.js'
import {polarityConflict} from '../src/memory/polarity.js'
import {calibrateContextTokens,recordContextSample} from '../src/context/calibration.js'
import {getCacheHealth,recordUsage} from '../src/gateway/usage.js'
import {archiveExecution,inspectExecution} from '../src/ops/execution-archive.js'
import {qqDefaults,readConfig} from '../src/desktop/config.js'
import {DesktopService} from '../src/desktop/service.js'
import {exportPortable,restorePortable} from '../src/db/portable-export.js'
import {logicalDigest} from '../src/db/backup.js'

const input={...q(''),target:'desktop' as const,message:'你好'}
test('032 收句静默随补发刷新，也尊重显式等待',async t=>{
    const {db}=setup(t)
    const s=new Reserved2(db,35)
    const push=(n:string)=>s.receive(id,{msgId:n,sourceKey:n,text:n,speaker:'1',at:false,poke:false},true)
    assert.equal(s.validateWait({}).quiet,12000)
    const signal=new AbortController().signal
    const pending=s.wait(id,{quietMs:35},signal)
    push('1')
    await new Promise(r=>setTimeout(r,10))
    push('2')
    const last=Date.now()
    assert.equal((await pending).messages.length,2)
    assert.ok(Date.now()-last>=30)
    push('3')
    assert.equal((await s.wait(id,{quietMs:0},signal)).newMessages.length,1)
})
test('032 发前两次合流后放行，没看过的消息不被确认',async t=>{
    const h=harness(t)
    await h.run(i=>{
        if(i>2) return []
        h.receive('补充'+i)
        return i===0?[send(),send('另一句')]:i===1?[['qq_send_burst',{messages:['一起说']}]]:[send('一起说')]
    })
    assert.equal(h.writes.length,1)
    assert.equal(h.writes[0]!.throughSeq,3)
    assert.equal(h.results()[0].newMessages[0].text,'补充0')
    assert.equal(h.results()[2].reason,'NEW_MESSAGES_ARRIVED')
    assert.equal(h.room().queue[0].seq,4)
})
test('032 同一轮主人私聊可省略令牌，错误凭据和跨目标仍拦截',async t=>{
    const h=harness(t)
    await h.run(i=>i<2?[['qq_social_state',{sessionToken:undefined}]]:i===2?[['qq_send_message',{text:'好呀',sessionToken:undefined}]]:[])
    assert.equal(h.writes.length,1)
    assert.doesNotMatch(JSON.stringify(h.results()),/SESSION_MISSING/)
    assert.throws(()=>validateSession('qq_send_message',{},'token',false),e=>e instanceof PreflightError&&e.reason==='SESSION_MISSING')
    const b=harness(t)
    await b.run(i=>i?[]:[{token:'bad'},{sessionToken:'bad'},{key:'bad'},{threadId:'elsewhere'}].map(a=>['qq_social_state',{sessionToken:undefined,...a}]))
    assert.deepEqual(b.results().map(r=>r.reason),['SESSION_MISMATCH','SESSION_MISMATCH','WRONG_SESSION_KEY','TARGET_MISMATCH'])
})
test('032 引用来自送达回执、对方来信或同会话补查',async t=>{
    const h=harness(t)
    h.respond(()=>'-25')
    await h.run(i=>i?[]:[send('一起散步')])
    h.receive('[CQ:reply,id=-25]好呀')
    h.receive('[CQ:reply,id=1]刚才')
    Object.assign(h.manager,{http:{getMsg:async(message_id:string)=>({message_id,sender:{user_id:message_id==='55'?'2':qqDefaults.ownerQQ},message:'sk-sentinel123 '+ '甲'.repeat(250)})}})
    h.receive('[CQ:reply,id=44]查一下')
    h.receive('[CQ:reply,id=55]别的会话')
    await new Promise(r=>setImmediate(r))
    const list=h.social.unread(id).messages
    const text=conversation(JSON.stringify(list),true)
    assert.match(text,/引用了你之前说的「一起散步」/)
    assert.match(text,/主人之前说的「来信」/)
    assert.equal(list[2]!.replyQuote?.text.length,200)
    assert.doesNotMatch(text,/sentinel/)
    assert.match(text,/引用了消息 #55/)
    assert.ok(h.manager.getQqLive().messages.some(m=>m.quote?.includes('一起散步')))
})
test('032 二十次真实压缩有界，原始摘要可搜，删除沿血缘失效',async t=>{
    const db=memory(t),backupDir=temp(t)
    const opts={...input,backupDir,config:{keepRecentTurns:0},provider:new MockProvider()}
    for(let i=0;i<20;i++){
        opts.asOf++
        await runChatTurn(db,opts)
        assert.ok((await compact(db,opts)).changed)
        const past=buildContext(db,opts).view.segments.filter(x=>x.kind==='episode')
        assert.ok(past.length<=8&&past.reduce((n,s)=>n+s.tokens,0)<=12000)
    }
    assert.equal(one(db,"select count(*) n from search_docs where kind='episode'").n,20)
    assert.ok(one(db,'select id from episode_rollups where level=3').id)
    db.exec('delete from episodes where rowid=(select min(rowid) from episodes)')
    assert.ok(one(db,"select id from episode_rollups where level=3 and state='invalidated'").id)
})
test('032 旧闻、无键中英文冲突和待确认对照',async t=>{
    assert.ok(polarityConflict('I like coffee','I hate coffee'))
    assert.ok(polarityConflict('我住在上海','我搬到北京'))
    assert.ok(!polarityConflict('我喜欢苹果','我讨厌咖啡'))
    t.after(()=>s.close())
    const s=new DesktopService({dataDir:temp(t),smoke:true})
    const db=s['db']
    function fact(body:string,when:number,confidence=.95){
        const id=String(when)
        db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values(?,'owner','desktop:main','desktop','user',?,?,?,?)").run(id,id,body,when,when)
        return saveFacts(db,'owner',50,[{id,role:'user',body,occurred_at:when}],[{body,speaker:'user',sourceMessageIds:[id],confidence}])[0]
    }
    const old=fact('我喜欢咖啡',10)
    assert.equal(fact('我讨厌咖啡',5),undefined)
    const pending=fact('我不喝咖啡',20,.5)!
    assert.equal(s.listCards({state:'disputed'})[0]!.conflictWith.id,old)
    await s.resolveDisputedCard(pending,'keep_old')
    const current=fact('我不再喜欢咖啡',30)
    assert.equal(one(db,'select state from memory_cards where id=?',current!).state,'disputed')
    await s.resolveDisputedCard(current!,'adopt')
    assert.equal(one(db,'select superseded_by from memory_cards where id=?',old!).superseded_by,current)
})
test('032 校准不折扣新增输入，不改请求，异常样本丢弃',t=>{
    const db=memory(t),a=buildContext(db,input)
    const e={scope:'s',threadId:'t',provider:'x',model:'y',at:1}
    for(const n of [19,301]) assert.equal(recordContextSample(db,'x',e,100,n,1),false)
    assert.equal(calibrateContextTokens(db,'x',100,50),150)
    for(const n of [300,20]) assert.ok(recordContextSample(db,'x',e,100,n,1))
    assert.equal(calibrateContextTokens(db,'x',100,50),280)
    recordContextSample(db,a.view.prefixHash,e,100,50,1)
    const b=buildContext(db,input)
    assert.deepEqual([a.messages,a.tools],[b.messages,b.tools])
    assert.equal(a.view.tokens-b.view.tokens,50)
})
test('032 缓存诊断区分首轮、缺报、低命中与版本变化，最多四百条',t=>{
    const db=memory(t)
    function log(n:number,hit=true){
        recordUsage(db,{scope:'s',threadId:'t',provider:'local',model:'flash',requestId:String(n),turnId:String(n),step:0,attempt:0,purpose:'chat',at:n,
            prefixHash:n<3?'a':'b',throughSeq:n<3?0:5,usage:{prompt_tokens:5000,...(hit?{cached_tokens:300}:{})}})
        return getCacheHealth(db,'s')
    }
    assert.equal(log(0).status,'first')
    assert.equal(log(1,false).status,'unknown')
    assert.equal(log(2).warning,false)
    assert.equal(log(3).reason,'压缩发布新版本')
    assert.ok(log(4).warning)
    for(let i=5;i<=401;i++) log(i)
    assert.equal(one(db,'select count(*) n from cache_events').n,400)
})
test('032 执行档案只留安全摘要，检查结果只在当轮可用',async t=>{
    const dataDir=temp(t),db=memory(t)
    for(let i=0;i<403;i++) archiveExecution(dataDir,'t',{at:i,tool:'sk-sentinel123',status:'完成',code:'private_diary',text:'秘密'})
    const folder=join(dataDir,'logs','executions')
    const text=readFileSync(join(folder,readdirSync(folder)[0]!),'utf8')
    assert.ok(text.trim().split('\n').length<=400&&Buffer.byteLength(text)<=65536)
    assert.doesNotMatch(text,/sentinel|private_diary|秘密/)
    assert.deepEqual(inspectExecution(dataDir,'other'),[])
    assert.throws(()=>executeTool(db,{...input,dataDir},'inspect_execution',{limit:11}))
    const provider=new MockProvider(r=>r.step?{content:'好了'}:{content:'',tool_calls:[{id:'read',type:'function',function:{name:'inspect_execution',arguments:'{}'}}]})
    await runChatTurn(db,{...input,dataDir,provider})
    assert.match(JSON.stringify(provider.calls[1]!.messages),/durationMs/)
    assert.doesNotMatch(JSON.stringify([buildContext(db,input).appended,rows(db,'select * from search_docs')]),/durationMs|inspect_execution/)
})
test('032 主动连续未回退避、暂停与恢复',t=>{
    const h=setup(t),c={...qqDefaults,allowPrivate:[qqDefaults.ownerQQ],enabled:true,checkIntervalMinMs:10,checkIntervalMaxMs:10,idleThresholdMs:0,minGapMs:100,probability:1}
    const s=new Reserved2(h.db,1,h.clock,()=>0)
    const check=()=>s.scheduled(c,true,false,()=>{})
    check()
    for(let i=0;i<3;i++){
        h.advance(100)
        if(i===2){assert.equal(check(),undefined);h.advance(200)}
        assert.ok(check())
        s.finish(id,true,'proactiveCheck',1)
    }
    h.advance(1000)
    assert.equal(check(),undefined)
    const push=(text:string)=>s.receive(id,{msgId:text,sourceKey:text,speaker:'1',text,at:false,poke:false},false)
    push('最近别主动找我')
    assert.equal(h.room().unansweredProactive,0)
    assert.equal(check(),undefined)
    push('以后可以主动找我')
    assert.ok(check())
})
test('032 换机不带凭据和私人日记，拒绝篡改，失败回滚，成功自动备份',async t=>{
    t.after(()=>s.close())
    const dir=temp(t),s=new DesktopService({dataDir:dir,smoke:true})
    const db=s['db'],file=join(dir,'copy.yuepack'),c=readConfig(dir)
    c.apiKey='KEY_SENTINEL'
    c.qq={...c.qq,httpToken:'HTTP_SENTINEL',wsToken:'WS_SENTINEL'}
    addEpisode(db,'owner',null,'diary','公开记录',1)
    db.exec("insert into scopes values('self','yue','private_diary','owner',0)")
    addEpisode(db,'self',null,'private_diary','PRIVATE_SENTINEL',2)
    exportPortable(db,file,c)
    const raw=gunzipSync(readFileSync(file)).toString()
    assert.doesNotMatch(raw,/SENTINEL|private_diary/)
    assert.match(raw,/公开记录/)
    addEpisode(db,'owner',null,'diary','恢复前',3)
    const before=logicalDigest(db)
    const bad=join(dir,'bad.yuepack')
    writeFileSync(bad,gzipSync(raw.replace('公开记录','篡改')))
    await assert.rejects(restorePortable(db,bad,dir,c.qq.ownerQQ),/PACK_INVALID/)
    await assert.rejects(restorePortable(db,file,dir,c.qq.ownerQQ,()=>{throw Error()}),/PACK_INVALID/)
    assert.equal(logicalDigest(db),before)
    assert.ok(existsSync(await s.restorePack(file)))
    assert.equal(one(db,"select count(*) n from episodes").n,2)
    assert.equal(one(db,"select body from episodes where kind='private_diary'").body,'PRIVATE_SENTINEL')
})
