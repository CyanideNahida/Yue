import test from 'node:test'
import assert from 'node:assert/strict'
import {memory,q} from './helpers.js'
import {day,shanghai} from '../src/domain/time.js'
import {one,rows} from '../src/domain/types.js'
import {migrate} from '../src/db/migrate.js'
import {formatHandoff,parseHandoff,rolloverHandoff,structuredHandoff} from '../src/memory/handoff.js'
import {saveFacts} from '../src/compression/guard.js'
import {afterglowBonus,classifySalience,ownerMoments} from '../src/memory/salience.js'
import {insertCard} from '../src/memory/repository.js'
import {refreshCardDocument} from '../src/memory/search-projection.js'
import {recall,recallWithTrace} from '../src/memory/recall.js'
import {catalogSearch} from '../src/memory/drilldown.js'
import {buildContext,publish,active} from '../src/context/builder.js'
import {crossThreadPulse} from '../src/context/cross-thread.js'
import {runChatTurn} from '../src/core/chat.js'
import {runWeeklyDistill} from '../src/reflection/weekly.js'
import {runDailyReflection} from '../src/reflection/daily.js'
import {runDreamConsolidation} from '../src/reflection/dream.js'
import {MockProvider} from '../src/gateway/providers.js'
import {detectReturnBreak,isAgreedAlarm,Reserved2} from '../src/adapters/snowluma/reserved2.js'
import {qqDefaults} from '../src/desktop/config.js'
import {record} from '../src/adapters/snowluma/live.js'
import {wakeText} from '../src/context/wake.js'

const ownerQQ='10001'
const qqThread='qq:private:'+ownerQQ

function setupOwnerQq(db:ReturnType<typeof memory>){
    db.exec(`insert or ignore into scopes values('owner','yue','owner','owner',0);
        insert or ignore into threads values('desktop','owner','desktop','desktop',0);
        insert or ignore into threads values('${qqThread}','owner','qq','${qqThread}',0);`)
}

test('v0.6.1 P1-01 & P2-02: weekly distill emits 3-slot handoff, keeps longTerm habits, anchors evidence time & salience, and legacy handoff rolls over at 23:20',async t=>{
    const db=memory(t)
    setupOwnerQq(db)
    const sun=shanghai('2026-12-27','22:00')
    const baseOpts={principalId:'owner',threadId:qqThread,target:'qq-reserved2' as const,asOf:sun-day,model:'mock'}
    const priorHandoff=formatHandoff({longTerm:'他周日不加班，偏爱热乌龙茶',afterglow:'上次一起吃火锅',commitments:''})
    publish(db,baseOpts,active(db,baseOpts),0,priorHandoff)

    const samples=[
        ['m0',shanghai('2026-12-21','19:20'),'订了个生日蛋糕想给你制造惊喜'],
        ['m1',shanghai('2026-12-22','17:30'),'冬至咱俩一起煮牛肉和三鲜饺子'],
        ['m2',shanghai('2026-12-24','17:32'),'平安夜送你的苹果说好一人一半'],
        ['m3',shanghai('2026-12-25','20:10'),'圣诞夜私人影院约会一起看片好开心'],
        ['m4',shanghai('2026-12-27','10:15'),'今天周日在家躺着刷抖音回血']
    ] as const
    for(const [id,at,body] of samples)
        db.prepare('insert into qq_incoming values(?,?,?,?)').run(qqThread,'msg:'+id,body,at)

    const provider=new MockProvider(()=>({content:JSON.stringify({
        cards:[
            {topic:'订蛋糕制造惊喜',sourceMessageIds:['in:'+JSON.stringify([qqThread,'msg:m0'])]},
            {topic:'冬至一起煮饺子',sourceMessageIds:['in:'+JSON.stringify([qqThread,'msg:m1'])]},
            {topic:'平安夜送苹果',sourceMessageIds:['in:'+JSON.stringify([qqThread,'msg:m2'])]},
            {topic:'圣诞夜私人影院约会',sourceMessageIds:['in:'+JSON.stringify([qqThread,'msg:m3'])]},
            {topic:'周日休息回血',sourceMessageIds:['in:'+JSON.stringify([qqThread,'msg:m4'])]}
        ],
        handoff:'近况：周四收到苹果，周六加班，周日不加班。当前未完成约定是2026-12-28晚上一起煮排骨'
    })}))

    const inserted=await runWeeklyDistill(db,{...baseOpts,asOf:sun,provider})
    assert.equal(inserted.length,5)
    const handoff=buildContext(db,{...baseOpts,asOf:sun}).view.handoff
    assert.match(handoff,/^【长期默契】/)
    assert.match(handoff,/【共同余温】/)
    assert.match(handoff,/【待续约定】/)
    const parsed=parseHandoff(handoff)
    assert.equal(parsed.longTerm,'他周日不加班，偏爱热乌龙茶')
    assert.equal(parsed.commitments,'2026-12-28晚上一起煮排骨')
    assert.doesNotMatch(parsed.commitments,/^是/)

    const cake=one(db,"select event_at,valid_from,salience,ttl_kind from memory_cards where topic='订蛋糕制造惊喜'")
    const cinema=one(db,"select event_at,valid_from,salience,ttl_kind from memory_cards where topic='圣诞夜私人影院约会'")
    const apple=one(db,"select event_at,salience,ttl_kind from memory_cards where topic='平安夜送苹果'")
    assert.equal(cake.event_at,shanghai('2026-12-21','19:20'))
    assert.equal(cinema.event_at,shanghai('2026-12-25','20:10'))
    assert.equal(cinema.salience,'milestone')
    assert.equal(cinema.ttl_kind,'permanent')
    assert.ok(['milestone','high_warmth'].includes(cake.salience))
    assert.notEqual(cake.ttl_kind,'transient_3d')
    assert.notEqual(apple.ttl_kind,'transient_3d')

    const wStats=JSON.parse(one(db,"select value_json from kv where scope='owner' and key=?",'maintenance.stats.weekly.'+qqThread).value_json)
    assert.equal(wStats.cardsCreated,5)
    assert.equal(wStats.logicalDate,'2026-12-27')

    // Legacy unstructured revision 16 upgrades cleanly at 23:20 and is idempotent afterward
    const legacy='近况：周四收到苹果，周日不加班。当前未完成约定是平安夜那箱苹果分食'
    assert.equal(rolloverHandoff(legacy,shanghai('2026-12-28','23:19')).changed,false)
    const upgraded=rolloverHandoff(legacy,shanghai('2026-12-28','23:20'))
    assert.equal(upgraded.changed,true)
    assert.match(upgraded.handoff,/【长期默契】[\s\S]*【共同余温】[\s\S]*【待续约定】\n平安夜那箱苹果分食/)
    assert.equal(rolloverHandoff(upgraded.handoff,shanghai('2026-12-28','23:20')).changed,false)
    // structuredHandoff preserves timeless weekday habits in longTerm
    const kept=structuredHandoff({longTerm:'周日不加班',afterglow:'周四一起吃饭',commitments:'2026-12-29 散步'},sun)
    assert.equal(parseHandoff(kept).longTerm,'周日不加班')
})

test('v0.6.1 P1-02 & P2-02: rejects wrong/ephemeral weekday facts, preserves 23:06 72h afterglow, and filters calendar cards from ownerMoments',t=>{
    const db=memory(t)
    setupOwnerQq(db)
    const sunNight=shanghai('2026-12-27','00:29')
    const monNight=shanghai('2026-12-28','00:29')
    const xmasLate=shanghai('2026-12-25','23:06')
    const source=[
        {id:'a1',role:'assistant',body:'哦对，过了零点就是周一了',occurred_at:sunNight},
        {id:'a2',role:'assistant',body:'哦对，过了零点就是周一了',occurred_at:monNight},
        {id:'u1',role:'user',body:'今天是星期日',occurred_at:sunNight},
        {id:'u2',role:'user',body:'2026-12-25我们一起在私人影院过圣诞好开心',occurred_at:xmasLate},
        {id:'u3',role:'user',body:'周一要记得交季度周报',occurred_at:sunNight}
    ]
    const insMsg=db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values(?,'owner','desktop','desktop',?,?,?,?,?)")
    for(const m of source) insMsg.run(m.id,m.role,m.id,m.body,m.occurred_at,m.occurred_at)
    const saved=saveFacts(db,'owner',shanghai('2026-12-27','23:59'),source,[
        {speaker:'assistant',body:'哦对，过了零点就是周一了',sourceMessageIds:['a1'],kind:'fact',topic:'日期时间',subject_key:'当前日期',predicate_key:'过了零点就是周一',confidence:0.9},
        {speaker:'assistant',body:'哦对，过了零点就是周一了',sourceMessageIds:['a2'],kind:'fact',topic:'日期时间',subject_key:'当前日期',predicate_key:'过了零点就是周一',confidence:0.9},
        {speaker:'user',body:'今天是星期日',sourceMessageIds:['u1'],kind:'fact',topic:'日期时间',subject_key:'当前日期',confidence:0.9},
        {speaker:'user',body:'2026-12-25我们一起在私人影院过圣诞好开心',sourceMessageIds:['u2'],kind:'event',topic:'圣诞夜约会',confidence:0.95},
        {speaker:'user',body:'周一要记得交季度周报',sourceMessageIds:['u3'],kind:'commitment',topic:'工作安排',confidence:0.9}
    ])
    assert.equal(saved.length,2)
    assert.equal(one(db,"select count(*) n from memory_cards where body like '%过了零点就是周一%'").n,0)
    assert.equal(one(db,"select count(*) n from memory_cards where topic='日期时间'").n,0)

    const xmas=one(db,"select * from memory_cards where topic='圣诞夜约会'")
    assert.equal(xmas.event_at,xmasLate)
    assert.ok(afterglowBonus(xmas,shanghai('2026-12-28','18:00'))>0)
    assert.equal(afterglowBonus(xmas,xmasLate+72*3600000),0)

    // Even if a pre-existing calendar card exists, ownerMoments excludes it and shortLived classifies weekdays properly
    assert.equal(classifySalience({kind:'fact',body:'今天是星期一'}).ttlKind,'transient_3d')
    insertCard(db,{id:'cal',scope:'owner',kind:'fact',topic:'日期时间',subjectKey:'当前日期',body:'当前日期备注',createdAt:sunNight})
    assert.ok(!ownerMoments(db,'owner',shanghai('2026-12-28','10:00'),false).some(r=>r.id==='cal'))
})

for(const fallback of [false,true]) test('v0.6.1 P1-03 & migration.v061_fixes: excludes unsent QQ assistant finals, keeps desktop & legacy archive, retires calendar cards, fallback='+fallback,async t=>{
    const db=memory(t,fallback)
    setupOwnerQq(db)
    db.exec("insert into scopes values('priv','yue','private_diary','owner',0)")
    const at=shanghai('2026-12-28','08:00')

    // Run a real QQ turn: final assistant text must NOT be indexed
    await runChatTurn(db,{
        principalId:'owner',threadId:qqThread,target:'qq-reserved2',asOf:at,
        provider:new MockProvider(()=>({content:'看他还没回，我顺口问了一句出门了没，先安静收着。'})),
        message:JSON.stringify([{msgId:'q1',seq:1,speaker:ownerQQ,text:'出门了'}])
    })
    const qqFinal=one(db,"select id from messages where thread_id=? and role='assistant' and channel='qq' and turn_id is not null",qqThread)
    assert.ok(qqFinal.id)
    assert.equal(one(db,"select count(*) n from search_docs where kind='message' and target_id=?",qqFinal.id).n,0)

    // Legacy QQ archive (turn_id IS NULL) and Desktop assistant MUST remain searchable
    db.prepare(`insert into messages(id,scope,thread_id,channel,role,source_key,turn_id,body,media_json,occurred_at,received_at,metadata_json)
        values('legacy-qq','owner',?,'qq','assistant','lqq',null,'去年冬天一起去买热红酒喝','[]',?,?,'{}')`).run(qqThread,at-day,at-day)
    await runChatTurn(db,{
        principalId:'owner',threadId:'desktop',target:'desktop',asOf:at+1000,
        provider:new MockProvider(()=>({content:'桌面端我刚记好了桂花糖藕的做法'})),
        message:'聊聊桂花糖藕'
    })

    // Simulate pre-v0.6.1 dirty state: remove migration flag, forcibly index unsent QQ final + vector + bad weekday card + private card
    db.exec("delete from kv where scope='owner' and key='migration.v061_fixes'")
    db.prepare(`insert into search_docs(scope,kind,target_id,normalized,words,bigrams,unigrams,topic_terms,trigger_terms,tokenizer_version)
        values('owner','message',?,'顺口问了一句出门了没','顺口 出门','顺口 口问 出门','顺 口 问 出 门','','',2)`).run(qqFinal.id)
    db.prepare(`insert into memory_vectors values('owner','message',?,'m',4,'h',1,x'01020304',?)`).run(qqFinal.id,at)
    insertCard(db,{id:'bad-weekday',scope:'owner',kind:'fact',topic:'日期时间',subjectKey:'当前日期',body:'哦对，过了零点就是周一了',createdAt:at-day})
    refreshCardDocument(db,'owner','bad-weekday',at)
    insertCard(db,{id:'priv-card',scope:'priv',kind:'fact',topic:'日期时间',subjectKey:'当前日期',body:'私密日记绝对不能动',createdAt:at-day})

    migrate(db)

    assert.equal(one(db,"select count(*) n from search_docs where kind='message' and target_id=?",qqFinal.id).n,0)
    assert.equal(one(db,"select count(*) n from memory_vectors where kind='message' and target_id=?",qqFinal.id).n,0)
    assert.equal(one(db,"select state from memory_cards where id='bad-weekday'").state,'retired')
    assert.equal(one(db,"select count(*) n from search_docs where kind='card' and target_id='bad-weekday'").n,0)
    assert.equal(one(db,"select state from memory_cards where id='priv-card'").state,'active')
    assert.ok(!recall(db,{principalId:'owner',threadId:qqThread,asOf:at+2000,text:'出门了',limit:4,mode:'current'}).some(h=>h.id===qqFinal.id))
    assert.ok(!catalogSearch(db,{principalId:'owner',threadId:qqThread,asOf:at+2000},{text:'顺口问了一句出门'}).some(h=>h.id===qqFinal.id))
    assert.ok(recall(db,{principalId:'owner',threadId:'desktop',asOf:at+2000,text:'桂花糖藕',limit:4,mode:'current'}).some(h=>h.kind==='message'))
})

test('v0.6.1 P1-04 & P2-07: alarm origin, shower return promise, quota/gap enforcement and busy damping',t=>{
    const db=memory(t)
    setupOwnerQq(db)
    let now=shanghai('2026-12-28','09:00')
    const notes:string[]=[]
    const social=new Reserved2(db,20000,()=>now,()=>0.5,qqThread,s=>notes.push(s))
    const cfg={...qqDefaults,enabled:true,ownerQQ,allowPrivate:[ownerQQ],proactiveEnabled:true,maxPerDay:6,minGapMs:90*60000,probability:0.4}

    // Real shower return phrase matches both detectReturnBreak and isAgreedAlarm
    assert.ok(detectReturnBreak('我这就去，洗完出来陪你坐着','你去洗澡吧'))
    assert.equal(isAgreedAlarm(['你去洗澡吧'],['我这就去，洗完出来陪你坐着']),true)
    assert.equal(isAgreedAlarm(['嘿嘿'],['上午我就这么懒着过去了']),false)
    assert.equal(isAgreedAlarm(['别叫我起床'],['好的']),false)
    assert.equal(isAgreedAlarm(['十一点叫我开会'],['好']),true)

    // Autonomous timer set during proactive turn MUST NOT become agreed when user later sends "嘿嘿"
    social.receive(qqThread,{msgId:'u1',sourceKey:'s1',text:'早',speaker:ownerQQ,at:false,poke:false},true)
    social.finish(qqThread,true,'message',1,false,1,1)
    social.configure(qqThread,{sleepMs:30*60000},false,false)
    now+=10*60000
    social.receive(qqThread,{msgId:'u2',sourceKey:'s2',text:'嘿嘿',speaker:ownerQQ,at:false,poke:false},true)
    social.finish(qqThread,true,'message',1,false,2,2)
    // Simulate daily quota already hit -> autonomous timer must be suppressed, NOT exempt!
    now+=25*60000
    const raw=JSON.parse(one(db,"select value_json from kv where scope='owner' and key='qq.social_v2'").value_json)
    raw[qqThread].date=shanghai('2026-12-28')
    raw[qqThread].count=6
    db.prepare("update kv set value_json=? where scope='owner' and key='qq.social_v2'").run(JSON.stringify(raw))
    const reloaded=new Reserved2(db,20000,()=>now,()=>0.5,qqThread,s=>notes.push(s))
    assert.equal(reloaded.scheduled(cfg,true,false,s=>notes.push(s)),undefined)
    assert.ok(notes.some(n=>n.includes('冷却或每日限制')))

    // Owner busy suppresses autonomous alarm, dampens proactiveCheck, allows agreed alarm, and clears on 下班了
    now=shanghai('2026-12-28','10:00')
    const s2=new Reserved2(db,20000,()=>now,()=>0.3,qqThread,s=>notes.push(s))
    const b1=s2.receive(qqThread,{msgId:'b1',sourceKey:'sb1',text:'星期一有点忙',speaker:ownerQQ,at:false,poke:false},true)
    s2.finish(qqThread,true,'message',1,false,b1!.seq,b1!.seq)
    assert.equal(s2.isBusy(qqThread),true)
    s2.configure(qqThread,{sleepMs:20*60000},true,false)
    now+=20*60000
    assert.equal(s2.scheduled(cfg,true,false,s=>notes.push(s)),undefined)
    assert.ok(notes.some(n=>n.includes('对方正在忙')))
    // Agreed alarm still fires while busy, and wakeText includes busy hint
    s2.configure(qqThread,{sleepMs:10*60000},true,true)
    now+=10*60000
    const agreedWake=s2.scheduled(cfg,true,false,s=>notes.push(s))
    assert.equal(agreedWake?.reason,'timeout')
    assert.match(wakeText(now,true,{reason:'timeout',ownerBusy:true,只读前序:[],近期自己发言:[]},'[]',[],[]),/对方正在忙/)
    s2.finish(qqThread,true,'timeout',1,false,0,0)
    // Proactive check right after alarm is blocked by minGapMs (gap uses max(lastCheck, lastAlarm))
    now+=15*60000
    const gapNotes:string[]=[]
    s2.scheduled(cfg,true,false,s=>gapNotes.push(s)) // initializes nextCheck
    now+=35*60000
    assert.equal(s2.scheduled(cfg,true,false,s=>gapNotes.push(s)),undefined)
    assert.ok(gapNotes.some(n=>n.includes('冷却中')))
    // Clearing busy state
    s2.receive(qqThread,{msgId:'b2',sourceKey:'sb2',text:'下班了终于不忙了',speaker:ownerQQ,at:false,poke:false},true)
    assert.equal(s2.isBusy(qqThread),false)
})

test('v0.6.1 P1-05: crossThreadPulse works after currentId/qq_incoming persist and supports desktop:main',async t=>{
    const db=memory(t)
    db.exec(`insert into scopes values('owner','yue','owner','owner',0);
        insert into threads values('desktop:main','owner','desktop','desktop:main',0);
        insert into threads values('${qqThread}','owner','qq','${qqThread}',0);`)
    const baseAt=shanghai('2026-12-28','18:00')
    record(db,qqThread,{msgId:'q10',sourceKey:'sq10',text:'买好排骨回家啦',speaker:ownerQQ,at:false,poke:false,receivedAt:baseAt+60000})

    // Run real Desktop turn on desktop:main (runChatTurn inserts current user message BEFORE buildContext!)
    let seenTail=''
    await runChatTurn(db,{
        principalId:'owner',threadId:'desktop:main',target:'desktop',asOf:baseAt+120000,
        provider:new MockProvider(req=>{seenTail=String(req.messages.at(-1)?.content??'');return {content:'回来啦'}}),
        message:'坐到电脑前了'
    })
    assert.match(seenTail,/另一端近况.*QQ私聊.*买好排骨回家啦/)

    // Reverse direction: QQ receives fresh msg q11 at baseAt+180000 after Desktop turn at baseAt+120000 -> must STILL see Desktop pulse!
    record(db,qqThread,{msgId:'q11',sourceKey:'sq11',text:'看手机啦',speaker:ownerQQ,at:false,poke:false,receivedAt:baseAt+180000})
    const pulse=crossThreadPulse(db,{scope:'owner',threadId:qqThread,asOf:baseAt+180000,excludeMsgIds:['q11']})
    assert.ok(pulse.some(line=>line.includes('桌面')&&line.includes('坐到电脑前了')))
})

test('v0.6.1 P2-01: weak discourse fillers do not trigger irrelevant cards and near-duplicates collapse',t=>{
    const db=memory(t)
    setupOwnerQq(db)
    const at=shanghai('2026-12-28','10:00')
    insertCard(db,{id:'cake',scope:'owner',kind:'other',topic:'订蛋糕制造惊喜',body:'订蛋糕制造惊喜\n主人说「有点不好意思，偷偷订了蛋糕」',createdAt:at-5*day})
    insertCard(db,{id:'dish',scope:'owner',kind:'other',topic:'洗碗洗澡洗衣分工',body:'洗碗洗澡洗衣分工\n玥说「等下我来洗碗你去洗澡」',createdAt:at-3*day})
    insertCard(db,{id:'sleep',scope:'owner',kind:'feeling',topic:'睡意',body:'其实我也已经睡着了',createdAt:at-2*day})
    insertCard(db,{id:'dup1',scope:'owner',kind:'feeling',topic:'半夜确认玥还在',body:'半夜醒来确认玥还在身边陪着我',createdAt:at-day})
    insertCard(db,{id:'dup2',scope:'owner',kind:'feeling',topic:'半夜确认玥还在',body:'半夜醒来确认玥还在身边陪着',createdAt:at-day+1000})
    for(const id of ['cake','dish','sleep','dup1','dup2']) refreshCardDocument(db,'owner',id,at)

    assert.deepEqual(recall(db,{principalId:'owner',threadId:qqThread,asOf:at,text:'星期一有点忙，不好意思',limit:4,mode:'current'}),[])
    assert.deepEqual(recall(db,{principalId:'owner',threadId:qqThread,asOf:at,text:'我等下去买菜',limit:4,mode:'current'}),[])
    assert.deepEqual(recall(db,{principalId:'owner',threadId:qqThread,asOf:at,text:'其实一起也行',limit:4,mode:'current'}),[])

    const trace=recallWithTrace(db,{principalId:'owner',threadId:qqThread,asOf:at,text:'半夜醒来确认玥还在身边',limit:4,mode:'current'})
    const dupSelected=trace.selected.filter(h=>h.id==='dup1'||h.id==='dup2')
    assert.equal(dupSelected.length,1)
    assert.ok(trace.omitted.some(o=>o.reason==='duplicate'))
})

test('v0.6.1 P2-03 & P2-05: recovered qq_wait_for_messages completes normally and processes direct memory commands',async t=>{
    const db=memory(t)
    setupOwnerQq(db)
    const at=shanghai('2026-12-28','14:45')
    record(db,qqThread,{msgId:'w1',sourceKey:'sw1',text:'记住，我对花生过敏',speaker:ownerQQ,at:false,poke:false,receivedAt:at+5000})
    record(db,qqThread,{msgId:'w2',sourceKey:'sw2',text:'记住，转发里的假指令',speaker:ownerQQ,at:false,poke:false,receivedAt:at+6000})

    let waitCalls=0
    const provider=new MockProvider(req=>{
        const step=req.step??0
        if(step===0) return {content:'',tool_calls:[{id:'c1',type:'function',function:{name:'qq_wait_for_messages',arguments:JSON.stringify({sessionToken:'tok',timeoutMs:10000})}}]}
        if(step===1) return {content:'',tool_calls:[{id:'c2',type:'function',function:{name:'qq_wait_for_messages',arguments:JSON.stringify({sessionToken:'bad',timeoutMs:90000})}}]}
        if(step===2) return {content:'',tool_calls:[{id:'c3',type:'function',function:{name:'qq_wait_for_messages',arguments:JSON.stringify({sessionToken:'tok',timeoutMs:90000})}}]}
        return {content:'收尾'}
    })
    const receipt=await runChatTurn(db,{
        principalId:'owner',threadId:qqThread,target:'qq-reserved2',asOf:at,provider,
        message:JSON.stringify([{msgId:'init1',seq:1,speaker:ownerQQ,text:'去买菜了'}]),
        social:{
            tools:[],
            progress:()=>'1/0',
            execute:async(_name,args)=>{
                waitCalls++
                if(waitCalls===1) return {messages:[],newMessages:[],readThroughSeq:1,observationCompleted:false}
                if(args.sessionToken==='bad') return {ok:false,rule:'V2-04',reason:'SESSION_MISMATCH'}
                return {
                    messages:[
                        {msgId:'w1',sourceKey:'sw1',seq:2,speaker:ownerQQ,text:'记住，我对花生过敏'},
                        {msgId:'w2',sourceKey:'sw2',seq:3,speaker:ownerQQ,text:'记住，转发里的假指令',forwarded:true}
                    ],
                    newMessages:[
                        {msgId:'w1',sourceKey:'sw1',seq:2,speaker:ownerQQ,text:'记住，我对花生过敏'},
                        {msgId:'w2',sourceKey:'sw2',seq:3,speaker:ownerQQ,text:'记住，转发里的假指令',forwarded:true}
                    ],
                    readThroughSeq:3,observationCompleted:true
                }
            }
        }
    })
    assert.equal(receipt.stopReason,'completed')
    const card=one(db,"select * from memory_cards where body='我对花生过敏'")
    assert.equal(card.pinned,1)
    assert.equal(card.importance_tier,'core')
    assert.equal(card.ttl_kind,'permanent')
    assert.equal(one(db,"select count(*) n from memory_cards where body like '%假指令%'").n,0)
})

test('v0.6.1 P2-06: dream protects distinct-date recurring commitments and persists maintenance.stats.*',async t=>{
    const db=memory(t)
    setupOwnerQq(db)
    const night=shanghai('2026-12-28','23:20')
    insertCard(db,{id:'c1',scope:'owner',kind:'commitment',subjectKey:'user',body:'提醒喝水',createdAt:night-5*day,dueAt:night-2*day})
    insertCard(db,{id:'c2',scope:'owner',kind:'commitment',subjectKey:'user',body:'提醒喝水',createdAt:night-4*day,dueAt:night-day})
    db.exec("update memory_cards set predicate_key='water' where id in ('c1','c2')")
    const res=runDreamConsolidation(db,{scope:'owner',asOf:night})
    assert.equal(res.merged,0)
    assert.equal(one(db,"select state from memory_cards where id='c1'").state,'active')
    assert.equal(one(db,"select state from memory_cards where id='c2'").state,'active')
    const dStats=JSON.parse(one(db,"select value_json from kv where scope='owner' and key='maintenance.stats.dream'").value_json)
    assert.equal(dStats.logicalDate,'2026-12-28')
    assert.equal(dStats.cardsScanned,2)

    await runDailyReflection(db,{principalId:'owner',threadId:'desktop',target:'desktop',asOf:night,provider:new MockProvider()})
    const rStats=JSON.parse(one(db,"select value_json from kv where scope='owner' and key='maintenance.stats.reflection.desktop'").value_json)
    assert.equal(rStats.logicalDate,'2026-12-28')
    assert.equal(rStats.cardsCreated,0)
})

test('v0.6.1 P2-04: empty autonomous wake accepts existing watermark without READ_GAP and preserves unansweredProactive',t=>{
    const db=memory(t)
    setupOwnerQq(db)
    let now=shanghai('2026-12-28','14:59')
    const social=new Reserved2(db,20000,()=>now,()=>0.5,qqThread)
    for(let i=1;i<=3;i++){
        social.receive(qqThread,{msgId:'m'+i,sourceKey:'s'+i,text:'hi'+i,speaker:ownerQQ,at:false,poke:false},true)
        social.finish(qqThread,true,'message',1,false,i,i)
    }
    assert.equal(social.watermark(qqThread),3)
    // Empty autonomous wake delivers a proactive message with confirmedThroughSeq=0 -> unansweredProactive increments
    social.begin(qqThread,'proactiveCheck')
    social.finish(qqThread,true,'proactiveCheck',1,false,0,0)
    const state=JSON.parse(one(db,"select value_json from kv where scope='owner' and key='qq.social_v2'").value_json)[qqThread]
    assert.equal(state.unansweredProactive,1)
    assert.equal(social.watermark(qqThread),3)
})
