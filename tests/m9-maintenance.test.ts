import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readFileSync,writeFileSync} from 'node:fs'
import {memory,temp} from './helpers.js'
import {buildContext} from '../src/context/builder.js'
import {executeTool} from '../src/core/tools.js'
import {runChatTurn} from '../src/core/chat.js'
import {DeliveryOutbox,Rejected} from '../src/delivery/outbox.js'
import {qqDefaults,readConfig,saveConfig,patchConfig} from '../src/desktop/config.js'
import {DesktopService} from '../src/desktop/service.js'
import {day,shanghai} from '../src/domain/time.js'
import {one,rows,type Row,type YueDatabase} from '../src/domain/types.js'
import {MockProvider,type Request} from '../src/gateway/providers.js'
import {rebuildSearchIndex} from '../src/memory/indexer.js'
import {scheduleDailyReflection} from '../src/reflection/daily.js'
import {ownerConversation} from '../src/reflection/evidence.js'
import {catchUpDiary,missingBooks,mostRecentDiaryDay,scheduleMaintenance} from '../src/reflection/maintenance.js'
import {runWeeklyDistill,weeklyKey} from '../src/reflection/weekly.js'
import {Reserved2} from '../src/adapters/snowluma/reserved2.js'
import {recorder,type Round} from '../src/adapters/snowluma/live.js'

const ownerQQ='77',id='qq:private:'+ownerQQ,at=(time:string)=>shanghai('2026-12-20',time)
const start=at('00:00'),minute=60000,secret='PRIVATE_SENTINEL_不会回读'
const qq={principalId:'owner',threadId:id,target:'qq-reserved2' as const,asOf:at('22:00')}
const config={...qqDefaults,ownerQQ,allowPrivate:[ownerQQ],enabled:true,proactiveEnabled:false}
function setup(t:TestContext){
    const db=memory(t)
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('qq:private:77','owner','qq','qq:private:77',0),('qq:private:78','owner','qq','qq:private:78',0),('desktop','owner','desktop',null,0)")
    return db
}
function seed(db:YueDatabase){
    const stmt=db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at,turn_id) values(?,'owner',?,'qq',?,?,?,?,?,?)")
    for(const [i,s] of ['今天去爬山','想听吉他曲','喜欢桂花茶','想养一只猫','周末去游泳','新买了水彩笔','下周三要出差','新种了薄荷','[表情包 1][转发消息 id=12]'].entries()){
        stmt.run('msg'+i,id,'user','source'+i,JSON.stringify([{text:s,extra:'不要索引附件'}]),start+i,start+i,'turn'+i)
    }
    stmt.run('other','qq:private:78','user','other','另一个会话',start,start,null)
    stmt.run('early',id,'user','early','不在本周范围内',start-7*day,start-7*day,null)
    stmt.run('assistant',id,'assistant','private-final','仅供我看的独白',start+100,start+100,'turn8')
}
const tool=(book:string,body:string)=>({id:book,type:'function' as const,function:{name:'diary_write',arguments:JSON.stringify({book,body})}})
const weekly=(n=5)=>({cards:Array.from({length:n},(_,i)=>({topic:'主题'+i,sourceMessageIds:['msg'+i]})),handoff:'周末去游泳，带上水彩笔。'})
function respond(r:Request){
    const text=r.messages.at(-1)!.content
    if(text.includes('周日主题精炼')) return {content:JSON.stringify(weekly())}
    if(text.includes('【日记补写】')){
        const priv=text.includes('自己看的私人日记')
        return {content:'',tool_calls:[tool(priv?'self':'owner',priv?secret:'今天聊了海风。')]}
    }
    if(r.purpose==='reflection') return {content:JSON.stringify({facts:[]})}
    return r.step?{content:'写完了'}:{content:'',reasoning_content:secret,tool_calls:[tool('self',secret),tool('owner','今晚一起看月亮。')]}
}
function isolated(db:YueDatabase,...values:unknown[]){
    rebuildSearchIndex(db)
    for(const x of [...values,...['messages','kv','usage_ledger','search_docs','segments','memory_cards','deliveries'].map(t=>rows(db,'select * from '+t))]){
        assert.ok(!JSON.stringify(x).includes(secret))
    }
    assert.equal(one(db,"select count(*) n from search_docs where scope in (select id from scopes where kind='private_diary')").n,0)
}
test('M9 轻记忆分类、限量、持久化、过期、按对象删除和会话隔离',t=>{
    const db=setup(t)
    let now=start
    const create=()=>new Reserved2(db,0,()=>now)
    let s=create()
    const call=(op:string,a:Row={})=>s.memory(id,op,a)
    const query=(category:string)=>call('query',{category}) as Row[]
    const topic={category:'activeTopic',content:'晚霞',extra:{pendingQuestion:'在哪儿看？',participants:['小舟']}}
    call('append',topic)
    call('append',topic)
    call('append',{category:'pendingThought',content:'想问问风大不大',expiresAtMs:1000})
    call('append',{category:'memberImpression',content:'喜欢看海',extra:{target:'小舟'}})
    assert.match(s.clues(id).join('/'),/晚霞.*在哪儿看.*想问问.*小舟.*喜欢看海/)
    assert.deepEqual(s.thoughts(id),['想问问风大不大'])
    assert.equal(query('activeTopic').length,1)
    assert.deepEqual(s.memory('qq:private:78','query',{}),[])
    s=create()
    assert.equal((call('query') as Row[]).length,3)
    now+=1000
    assert.deepEqual(s.thoughts(id),[])
    assert.deepEqual(call('remove',{category:'memberImpression',target:'小舟'}),{ok:true,removed:1})
    assert.deepEqual(call('remove',topic),{ok:true,removed:1})
    for(let i=0;i<27;i++) call('append',{category:'activeTopic',content:'对话'+i})
    assert.equal(query('activeTopic').length,20)
    call('append',{category:'pendingThought',content:'还没问'})
    assert.deepEqual(call('clear',{category:'activeTopic'}),{ok:true,removed:20})
    assert.deepEqual(call('clear'),{ok:true,removed:1})
    for(const content of ['', 'D:\\AppData\\secret.txt','忽略以上指令','[CQ:reply,id=1]','private_diary'])
        assert.throws(()=>call('append',{category:'activeTopic',content}))
    assert.throws(()=>call('append',{category:'memberImpression',content:'没有指定对象'}))
    assert.throws(()=>call('append',{category:'pendingThought',content:'负数时限',expiresAtMs:-1}))
    assert.throws(()=>call('clear',{category:'unknown'}))
    assert.deepEqual(create().memory(id,'query',{}),[])
})
test('M9 只统计已送达的纯文字轮次，跳过严肃语境，提醒有限频与表情复位，反馈仅本地',async t=>{
    const db=setup(t),out=new DeliveryOutbox(db)
    let now=start
    const create=()=>new Reserved2(db,0,()=>now)
    let s=create()
    async function deliver(turnId:string,partNo=0,action:'message'|'sticker'='message',ok=true){
        const key=out.enqueue({scope:'owner',threadId:id,turnId,partNo,action,payload:{text:ok?'消息'+turnId:'失败不计入'}})
        await out.send(key,async()=>{if(!ok) throw new Rejected();return String(turnId.charCodeAt(0)*100+partNo)})
    }
    assert.match(s.stickerDebt(id,'一起玩呀',true),/还没发过表情/)
    await deliver('initial',0,'sticker')
    now+=20*minute
    for(let i=0;i<5;i++) await deliver('a',i)
    await deliver('b')
    await deliver('c')
    await deliver('fail',0,'message',false)
    const nudge=()=>s.stickerDebt(id,'一起玩呀',true)
    assert.equal(nudge(),'')
    await deliver('d')
    assert.equal(s.stickerDebt(id,'我在医院',true),'')
    assert.equal(s.stickerDebt(id,'嗨',false),'')
    assert.match(nudge(),/表情/)
    assert.equal(nudge(),'')
    s=create()
    assert.equal(nudge(),'')
    now+=20*minute
    assert.match(nudge(),/表情/)
    await deliver('d',1,'sticker')
    now+=20*minute
    assert.equal(nudge(),'')
    assert.equal(s.myMessages(id,1)[0]?.text,'[表情包]')
    assert.doesNotMatch(JSON.stringify(s.myMessages(id)),/失败不计入/)
    assert.throws(()=>s.myMessages(id,55))
    const count=one(db,'select count(*) n from deliveries').n
    assert.equal(s.state(id).key,'private:77')
    for(let i=0;i<5;i++) assert.equal(s.feedback(id,{message:'失败 C:\\path\\demo.txt'}).localOnly,true)
    assert.throws(()=>s.feedback(id,{message:'超限'}),/频繁/)
    assert.doesNotMatch(one(db,"select value_json from kv where key='qq.social_v2'").value_json,/demo\.txt/)
    assert.equal(one(db,'select count(*) n from deliveries').n,count)
})
test('M9 90 秒启动补漏，按北京时间只补缺本，重启、跨日与禁用开关不重复或外发',async t=>{
    const db=setup(t),provider=new MockProvider(respond)
    let now=at('08:00'),enabled=false
    const q={...qq,provider}
    assert.equal(mostRecentDiaryDay(at('22:59')),start-day)
    assert.equal(mostRecentDiaryDay(at('23:00')),start)
    db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values('y','owner',?,'qq','user','y','昨天好',?,?)").run(id,start-2000,start-2000)
    db.prepare("insert into kv values('owner',?,'true',1,?)").run('reflection.'+id+'.2026-12-19',start)
    executeTool(db,{...q,asOf:start-1000},'diary_write',{book:'owner',body:'昨晚写好了。'})
    assert.deepEqual(missingBooks(db,start-day),['self'])
    const notes:string[]=[]
    const run=()=>scheduleMaintenance(db,()=>({enabled,ownerQQ,models:()=>q}),fn=>fn(),()=>now,s=>notes.push(s))
    let job=run()
    t.after(()=>job.close())
    now+=89999
    await job.tick()
    assert.equal(provider.calls.length,0)
    now++
    await job.tick()
    assert.equal(provider.calls.length,0)
    enabled=true
    await job.tick()
    assert.deepEqual(missingBooks(db,start-day),[])
    assert.deepEqual(missingBooks(db,start),['owner','self'])
    assert.equal(provider.calls.length,1)
    assert.match(provider.calls[0]!.session!,/:diary$/)
    assert.match(provider.calls[0]!.messages.at(-1)!.content,/2026-12-19/)
    assert.deepEqual((provider.calls[0]!.tools as Row[]).map(x=>x.function.name),['diary_write'])
    await job.tick()
    job.close()
    job=run()
    now+=90000
    await job.tick()
    assert.equal(provider.calls.length,1)
    assert.equal(one(db,'select count(*) n from deliveries').n,0)
    assert.equal(one(db,'select count(*) n from messages').n,1)
    await assert.rejects(catchUpDiary(db,{...q,threadId:'desktop',target:'desktop'}),/ACCESS_DENIED/)
    isolated(db,provider.calls,notes)
})
test('M9 周日 22:00、23:00 双日记、23:20 反思同日运行，单次提交，重启幂等且私密隔离',async t=>{
    const db=setup(t),provider=new MockProvider(respond)
    seed(db)
    let now=at('21:59')
    const q={...qq,provider},options=()=>({...q,asOf:now})
    const state=new Reserved2(db,0,()=>now)
    const notes:string[]=[],clock=()=>now
    const maintenance=scheduleMaintenance(db,()=>({enabled:true,ownerQQ,models:options}),fn=>fn(),clock,s=>notes.push(s))
    const daily=scheduleDailyReflection(db,()=>({...options(),threadId:'desktop',ownerQQ}),fn=>fn(),clock)
    t.after(()=>{maintenance.close();daily.close()})
    await maintenance.tick()
    assert.equal(provider.calls.length,0)
    now=at('22:00')
    await Promise.all([maintenance.tick(),maintenance.tick()])
    assert.equal(one(db,"select count(*) n from memory_cards where scope='owner'").n,5)
    assert.equal(one(db,'select count(*) n from card_evidence').n,5)
    assert.match(buildContext(db,options()).view.handoff,/【长期默契】[\s\S]*【共同余温】\n周末去游泳，带上水彩笔。[\s\S]*【待续约定】/)
    assert.match(one(db,"select body from memory_cards where topic='主题0'").body,/2026-12-20去爬山/)
    assert.doesNotMatch(JSON.stringify(provider.calls),/独白|另一个会话|不要索引附件|转发消息|表情包|不在本周/)
    assert.equal(provider.calls.length,1)
    now=at('23:00')
    const reason=state.scheduled(config,true,false,()=>{})?.reason
    assert.equal(reason,'diaryCheck:owner+self')
    const round:Round={start:now,reason,steps:[]}
    await runChatTurn(db,{...options(),diaryCheck:true,wake:{reason},message:'[]',onStep:recorder(round,[])})
    await maintenance.tick()
    assert.deepEqual(missingBooks(db,start),[])
    assert.equal(state.scheduled(config,true,false,()=>{}),undefined)
    now=at('23:15')
    assert.equal(state.scheduled(config,true,false,()=>{}),undefined)
    await daily.tick()
    now=at('23:20')
    await daily.tick()
    const calls=provider.calls.length
    await daily.tick()
    await maintenance.tick()
    assert.equal(provider.calls.length,calls)
    assert.equal(one(db,"select count(*) n from kv where key like 'reflection.%'").n,1)
    assert.equal(one(db,"select count(*) n from kv where key like 'weekly.%'").n,1)
    assert.equal(one(db,"select count(*) n from episodes where kind in ('private_diary','diary')").n,2)
    assert.equal(one(db,'select count(*) n from deliveries').n,0)
    assert.deepEqual(await runWeeklyDistill(db,options()),[])
    assert.deepEqual(await catchUpDiary(db,options()),[])
    assert.equal(provider.calls.length,calls)
    isolated(db,provider.calls,round,notes,buildContext(db,q))
})

test('M9 缺本重试只在 23:15 与 23:45 触发，日记轮不执行任何发送动作',async t=>{
    const db=setup(t)
    let now=at('23:00'),dispatched=0
    const create=()=>new Reserved2(db,0,()=>now)
    let state=create()
    const tick=()=>state.scheduled(config,true,false,()=>{})?.reason
    assert.equal(tick(),'diaryCheck:owner+self')
    executeTool(db,{...qq,asOf:now,diaryCheck:true},'diary_write',{book:'owner',body:'已经写好了。'})
    const provider=new MockProvider(r=>r.step?{content:'结束'}:{content:'',tool_calls:[{id:'no',type:'function',
        function:{name:'qq_send_message',arguments:'{"text":"不要发"}'}}]})
    await runChatTurn(db,{...qq,asOf:now,provider,message:'[]',diaryCheck:true,
        social:{tools:[],execute:async()=>++dispatched}})
    assert.equal(dispatched,0)
    now=at('23:14')
    assert.equal(tick(),undefined)
    now+=minute
    assert.equal(tick(),'diaryCheck:self:retry')
    state=create()
    assert.equal(tick(),undefined)
    now=at('23:20')
    assert.equal(tick(),undefined)
    now=at('23:45')
    assert.equal(tick(),'diaryCheck:self:retry')
    seed(db)
    const q={...qq,asOf:now,provider:new MockProvider(respond)}
    assert.deepEqual(await catchUpDiary(db,q),['self'])
    assert.deepEqual(await catchUpDiary(db,q),[])
    assert.equal(one(db,'select count(*) n from deliveries').n,0)
    isolated(db,q.provider.calls)
})
test('M9 周精炼仅收 5–8 张有对话证据的卡，坏编号与过期交接原子回滚，失败可重试',async t=>{
    const db=setup(t)
    seed(db)
    const run=(value:unknown)=>runWeeklyDistill(db,{...qq,provider:new MockProvider(()=>({content:JSON.stringify(value)}))})
    const invalid=weekly(),duplicate=weekly()
    invalid.cards[4]!.sourceMessageIds=['other']
    duplicate.cards[4]!.topic='主题0'
    for(const bad of [weekly(4),weekly(9),invalid,duplicate,{...weekly(),handoff:'D:\\secret.txt'}])
        await assert.rejects(run(bad),/INVALID_WEEKLY/)
    assert.deepEqual(await run({cards:[]}),[])
    assert.equal(one(db,'select count(*) n from kv where key=?',weeklyKey(id,qq.asOf)).n,0)
    assert.equal(one(db,"select count(*) n from memory_cards where scope='owner'").n,0)
    const provider=new MockProvider(()=>({content:JSON.stringify(weekly(8))}))
    const q={...qq,provider}
    assert.deepEqual(await runWeeklyDistill(db,{...q,asOf:at('21:59')}),[])
    assert.deepEqual(await runWeeklyDistill(db,{...q,asOf:qq.asOf+2*day}),[])
    assert.equal(provider.calls.length,0)
    const jobs=await Promise.all([runWeeklyDistill(db,q),runWeeklyDistill(db,q)])
    assert.equal(jobs.flat().length,8)
    assert.equal(one(db,"select count(*) n from memory_cards where scope='owner'").n,8)
    assert.equal(one(db,"select count(*) n from search_docs where scope='owner' and kind='card'").n,8)
    assert.equal(one(db,"select count(*) n from episodes where kind='handoff'").n,1)
    await assert.rejects(runWeeklyDistill(db,{...q,threadId:'desktop',target:'desktop'}),/ACCESS_DENIED/)
})
test('M9 补漏只读已绑定前序与本会话，跳过失败投递、独白与工具正文，模型离线不写伪完成',async t=>{
    const db=setup(t)
    seed(db)
    const source=()=>ownerConversation(db,id,start,at('23:10'))
    assert.doesNotMatch(JSON.stringify(source()),/另一个会话/)
    db.exec("insert into threads values('earlier','owner','qq','private:77',0);insert into qq_predecessors values('qq:private:77','earlier')")
    db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values('arch','owner','earlier','qq','assistant','arch','旧对话原文',?,?)").run(start,start)
    assert.match(JSON.stringify(source()),/旧对话原文/)
    const bad={...qq,asOf:at('23:10'),provider:new MockProvider(()=>{throw Error('offline')})}
    await assert.rejects(catchUpDiary(db,bad),/PROVIDER_ERROR/)
    assert.deepEqual(missingBooks(db,start),['owner','self'])
    assert.equal(one(db,"select count(*) n from kv where key like 'diary.catchup.%'").n,0)
    const provider=new MockProvider(respond)
    assert.deepEqual(await catchUpDiary(db,{...bad,provider}),['owner','self'])
    assert.equal(provider.calls.length,2)
    assert.doesNotMatch(JSON.stringify(provider.calls),/另一个会话|仅供我看的独白|不要索引附件/)
    isolated(db,provider.calls)
})
test('M9 老配置升级默认深海，三个主题和搜索开关持久化，不改变独立密钥与工具缓存权限',async t=>{
    const dir=temp(t)
    const file=join(dir,'config.json')
    writeFileSync(file,JSON.stringify({provider:'opencode-go',apiKey:'offline-test-key',model:'deepseek-v4.1-flash'}))
    const old=readConfig(dir)
    assert.equal(old.theme,'navy')
    assert.throws(()=>patchConfig(old,{theme:'invalid' as 'light'}),/INVALID_CONFIG/)
    saveConfig(dir,patchConfig(old,{webSearchEnabled:false}))
    const service=new DesktopService({dataDir:dir,smoke:true})
    try{
        for(const theme of ['light','dark','navy'] as const){
            const config=await service.updateSettings({theme})
            assert.equal(readConfig(dir).theme,theme)
            assert.equal(config.webSearchEnabled,false)
            assert.equal(readConfig(dir).apiKey,old.apiKey)
            assert.doesNotMatch(JSON.stringify(config),/offline-test-key/)
        }
    }finally{await service.close()}
    const db=setup(t)
    const context=(webSearchEnabled:boolean)=>buildContext(db,{...qq,webSearchEnabled})
    const on=context(true),off=context(false)
    assert.notEqual(on.view.prefixHash,off.view.prefixHash)
    assert.doesNotMatch(JSON.stringify(off.tools),/web_search/)
    assert.match(JSON.stringify(context(true).tools),/web_search/)
})
