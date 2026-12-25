import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {memory,q,temp} from './helpers.js'
import {harness,send,read} from './qq-harness.js'
import {changelog} from '../src/desktop/changelog.js'
import {checkUpdate} from '../src/desktop/updater.js'
import {recallWithTrace} from '../src/memory/recall.js'
import {supersedeCard} from '../src/memory/temporal.js'
import {insertCard} from '../src/memory/repository.js'
import {rebuildSearchIndex} from '../src/memory/indexer.js'
import {relativeTime} from '../src/memory/relative-time.js'
import {day,shanghai} from '../src/domain/time.js'
import {one,rows,type YueDatabase} from '../src/domain/types.js'
import {buildContext} from '../src/context/builder.js'
import {recordRecall} from '../src/context/visibility.js'
import {saveFacts} from '../src/compression/guard.js'
import {executeTool} from '../src/core/tools.js'
import {migrate} from '../src/db/migrate.js'

test('v031 repeated mismatch ends the turn',async t=>{
    const h=harness(t)
    await h.run(i=>i<3?[['qq_social_state',{sessionToken:'wrong'}]]:i===3?[read]:i===4?[send()]:[])
    const r=h.results()
    assert.equal(r[0].reason,'SESSION_MISMATCH')
    assert.match(r[0].hint,/sessionToken.*token/)
    assert.equal(h.provider.calls.length,2)
    assert.equal(h.writes.length,0)
    const handle=h.provider.calls[0]!.messages.map(m=>m.content).join('').match(/会话令牌 ([a-f0-9-]{36})/)![1]!
    assert.ok(!JSON.stringify([h.saved(),rows(h.db,'select * from messages'),r]).includes(handle))
})
for(const [rule,body] of [['V2-02','记下来'],['V2-03','sk-sentinelxxxxx'],['SESSION_MISMATCH','正常']] as const)
    test('v031 freeze '+rule,async t=>{
        const h=harness(t),n=rule==='SESSION_MISMATCH'?3:1
        await h.run(i=>i<n?(n===1?[send(body)]:[['qq_send_message',{text:body,sessionToken:'bad'}]]):i===n?[send()]:[])
        const r=rows(h.db,"select body from messages where role='tool' order by seq").map(m=>JSON.parse(m.body))
        assert.equal(n===1?r[0].rule:r[0].reason,rule)
        if(n===3) assert.match(r[0].hint,/sessionToken/)
        assert.equal(h.provider.calls.length,rule==='V2-02'?3:n===3?2:1)
        assert.equal(h.writes.length,rule==='V2-02'?1:0)
    })
test('v031 changelog and verified same/new release notes',async t=>{
    const dir=resolve(temp(t))
    assert.equal(changelog.length,22)
    for(const c of changelog){
        assert.match(c.releasedAt,/^\d{4}-\d\d-\d\d [012]\d:[0-5]\d$/)
        assert.ok(c.notes.length>=2&&c.notes.length<=4)
    }
    const m={version:'0.5.7',installer:'Yue Setup 0.5.7.exe',size:1,notes:['新说明','新说明',changelog[0]!.notes[0]],
        releasedAt:new Date().toISOString(),sha256:createHash('sha256').update('a').digest('hex')}
    writeFileSync(join(dir,m.installer),'a')
    writeFileSync(join(dir,'update-manifest.json'),JSON.stringify(m))
    for(const version of ['0.3.1','0.5.7']){
        const r=await checkUpdate(version,dir)
        assert.equal(r.changelog?.length,22)
        assert.deepEqual(r.changelog?.[0]?.notes,['新说明',...changelog[0]!.notes])
    }
})
const at=shanghai('2026-12-20')
function card(db:YueDatabase,id:string,body:string,kind='event',createdAt=1,importance=.5){
    insertCard(db,{id,scope:'s',kind,createdAt,body,importance})
}
test('v031 greeting gate, explicit question and traditional spelling',t=>{
    const db=memory(t)
    card(db,'b','小龍貓喜歡散步')
    rebuildSearchIndex(db)
    for(const text of ['嗯嗯','在吗？','哈哈','晚安','好呀','哦哦']){
        const r=recallWithTrace(db,q(text))
        assert.equal(r.gate,'query_gate')
        assert.deepEqual(r.selected,[])
    }
    for(const text of ['還記得小龍貓嗎','小龙猫','上次','2025-11-20'])
        assert.equal(recallWithTrace(db,q(text)).gate,'pass')
    assert.equal(recallWithTrace(db,q('小龙猫')).selected[0]?.id,'b')
})
test('v031 changing decay reorders but never admits or removes evidence',t=>{
    const db=memory(t)
    card(db,'old','鲸鱼看海','event',1,.7)
    card(db,'new','鲸鱼喷水','event',at,.5)
    rebuildSearchIndex(db)
    const run=(halfLifeDays:number)=>recallWithTrace(db,{...q('鲸鱼'),asOf:at},{halfLifeDays})
    const fast=run(1),slow=run(1e8)
    assert.deepEqual(fast.passed.sort(),slow.passed.sort())
    assert.equal(fast.selected[0]?.id,'new')
    assert.equal(slow.selected[0]?.id,'old')
})
test('deduplicate before quotas and apply the fact cap in rank order',t=>{
    const db=memory(t)
    for(const [i,body] of ['鲸鱼游过大海','鲸鱼游过大海。','鲸鱼约好出门','鲸鱼爱吃鱼','鲸鱼喜欢茶','鲸鱼爱唱歌'].entries())
        card(db,'c'+i,body,i<3?'event':'fact',1,i===0?.9:.5)
    rebuildSearchIndex(db)
    const run=(limit:number,factCap=2)=>recallWithTrace(db,{...q('鲸鱼'),limit},{factCap})
    assert.equal(run(6).selected.length,4)
    assert.ok(run(6).omitted.some(m=>m.reason==='duplicate'&&m.id==='c1'))
    const ranked=run(6).selected
    assert.ok(ranked.every((hit,i)=>!i||ranked[i-1]!.rank>=hit.rank))
    assert.deepEqual(run(2).selected,ranked.slice(0,2))
    assert.deepEqual(run(2,0).selected.map(m=>m.id).sort(),['c0','c2'])
    assert.equal(run(5,1).selected.length,3)
})
test('v031 snapshot, actual injection, cooldown, manual and explicit bypass',t=>{
    const db=memory(t)
    const context={...q(''),input:'海边',target:'desktop' as const,asOf:at}
    const first=buildContext(db,context)
    assert.match(one(db,'select omitted_json from recall_traces').omitted_json,/already_visible/)
    card(db,'b','海边野餐','event',at-day)
    rebuildSearchIndex(db)
    const next=buildContext(db,context)
    assert.match(next.tailNote,/昨天/)
    assert.equal(buildContext(db,context).hits.length,0)
    assert.match(one(db,'select omitted_json from recall_traces order by id desc').omitted_json,/repeat_cooldown/)
    assert.match(JSON.stringify(executeTool(db,context,'memory_search',{text:'海边'})),/海边野餐/)
    const again=buildContext(db,{...context,input:'还记得海边吗',asOf:at+day})
    assert.match(again.tailNote,/前天/)
    assert.equal(again.view.prefixHash,first.view.prefixHash)
    assert.deepEqual(first.tools,again.tools)
    for(let i=0;i<12;i++) buildContext(db,{...context,asOf:at+day,input:'嗯嗯'})
    assert.equal(buildContext(db,{...context,asOf:at+day}).hits[0]?.id,'b')
    db.exec("update memory_cards set state='retired' where id='b'")
    assert.ok(one(db,'select count(*) n from recall_traces where invalidated=1').n>=2)
})
test('v031 event date before insertion date and calendar labels',t=>{
    const db=memory(t)
    const body='昨天去看梅花'
    db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values('m','s','t','desktop','user','m',?,?,?)").run(body,at,at)
    const [id]=saveFacts(db,'s',at,rows(db,'select * from messages'),[{speaker:'user',kind:'event',body,sourceMessageIds:['m']}])
    assert.equal(one(db,'select event_at from memory_cards where id=?',id!).event_at,at-day)
    const run=(date:string)=>recallWithTrace(db,{...q(date),asOf:at}).selected.some(m=>m.id===id)
    assert.ok(run('2026-12-19')&&!run('2026-12-20'))
    const context=buildContext(db,{...q(''),asOf:at,target:'desktop',input:'梅花'})
    assert.match(JSON.stringify(context.prefix),/2026-12-19/)
    supersedeCard(db,{oldId:id!,newCard:{id:'better',scope:'s',createdAt:at+1,body:'去看梅花',kind:'event'},at:at+1,messageIds:['m']})
    assert.equal(one(db,'select invalidated from recall_traces').invalidated,1)
    assert.equal(relativeTime(at-11*day,at),'上周三')
    assert.equal(relativeTime(shanghai('2025-11-20'),at),'去年 11 月 20 日')
})
test('v031 bounded traces, private scope, secrets and migration replay',t=>{
    const db=memory(t)
    db.exec("insert into scopes values('private_diary','yue','private_diary','p',0)")
    insertCard(db,{id:'hidden',scope:'private_diary',createdAt:1,body:'海边私密哨兵',kind:'fact'})
    rebuildSearchIndex(db)
    const r=recallWithTrace(db,q('海边'))
    for(let i=0;i<302;i++) recordRecall(db,'s','t',i,'token=abcdefg',r,[{id:'a',body:'海边漫步'}])
    recordRecall(db,'private_diary','t',0,'私密哨兵',r,[])
    migrate(db)
    const traces=rows(db,'select * from recall_traces')
    assert.equal(traces.length,300)
    assert.doesNotMatch(JSON.stringify(traces),/私密哨兵|hidden|abcdefg|海边漫步/)
    assert.equal(one(db,"select count(*) n from search_docs where scope='private_diary'").n,0)
    assert.equal(one(db,'select min(at) n from recall_traces').n,2)
})

test('v031 old cards survive one-time migration and reindex',t=>{
    const db=memory(t)
    db.exec(`drop trigger trace_delete; drop trigger trace_change; drop table recall_traces;
        drop index card_event_time; drop index idx_cards_scope_state_event; alter table memory_cards drop column event_at;
        update search_docs set tokenizer_version=1`)
    migrate(db)
    migrate(db)
    assert.equal(one(db,"select body from memory_cards where id='a'").body,'海边漫步')
    assert.equal(one(db,"select tokenizer_version from search_docs where target_id='a'").tokenizer_version,2)
    assert.equal(one(db,'pragma integrity_check').integrity_check,'ok')
})
test('v031 weak evidence tightens quota and rare names rescue long questions',t=>{
    const db=memory(t,true)
    for(let i=0;i<80;i++) card(db,'extra'+i,'普通材料第'+i+'页')
    card(db,'rare','岚溪出发了')
    rebuildSearchIndex(db)
    const weak=recallWithTrace(db,q('普通材料包'))
    assert.ok(weak.selected.length>0&&weak.selected.length<=2)
    assert.equal(recallWithTrace(db,q('想知道岚溪后来去了哪个地方旅行')).selected[0]?.id,'rare')
})
