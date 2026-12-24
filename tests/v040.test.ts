import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {openDatabase,type YueDatabase} from '../src/db/open.js'
import {migrate,verifyDatabase} from '../src/db/migrate.js'
import {one} from '../src/domain/types.js'
import {insertCard} from '../src/memory/repository.js'
import {mentionedCommitmentIds,getUpcomingCommitments} from '../src/memory/prospective.js'
import {runChatTurn} from '../src/core/chat.js'
import {MockProvider} from '../src/gateway/providers.js'
import {DesktopService} from '../src/desktop/service.js'
import {temp} from './helpers.js'
import {harness,send,id} from './qq-harness.js'

const owner="insert into scopes values('owner','yue','owner','owner',0),('private_diary','yue','private_diary','owner',0);insert into threads values('desktop','owner','desktop',null,0)"
for(const searchMode of ['fts5','fallback'] as const){
    test('0.3.5 → 0.4.0 '+searchMode,t=>{
        const db=openDatabase(':memory:',{searchMode})
        t.after(()=>db.close())
        for(const file of ['001-core','002-fts','003-verbatim-assets','004-media','005-v031-memory','006-v032-sustainability','007-v033-integrity']){
            if(file==='002-fts'&&searchMode==='fallback') continue
            db.exec(readFileSync('src/db/migrations/'+file+'.sql','utf8'))
        }
        db.exec(owner+`;
            pragma user_version=1;
            insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at)
                values('m','owner','desktop','desktop','user','msg1','明天陪小林复查',1700000000000,1700000000001);
            insert into episodes(id,scope,thread_id,kind,body,started_at,ended_at,content_hash,created_at)
                values('e','owner','desktop','conversation','约好陪小林去医院',1700000000000,1700000000020,'e1',1700000000021);
            insert into memory_cards(id,scope,kind,body,importance,created_at,updated_at,source_digest,event_at) values
                ('a','owner','fact','小林恐高',0.9,1700000000000,1700000000000,'a1',null),
                ('b','owner','commitment','陪小林复查',0.5,1700000000000,1700000000000,'b1',1700086400000),
                ('c','owner','feeling','有点困',0.1,1700000000000,1700000000000,'c1',null),
                ('d','private_diary','fact','小陈恐高',0.9,1700000000000,1700000000000,'d1',null)`)
        migrate(db)
        migrate(db)
        assert.deepEqual(verifyDatabase(db),{integrityCheck:true,foreignKeyViolations:0})
        assert.equal(one(db,'select count(*) n from search_docs').n,5)
        assert.ok(one(db,"select trigger_terms from search_docs where target_id='a'").trigger_terms)
        assert.equal(one(db,"select importance_tier from memory_cards where id='a'").importance_tier,'core')
        assert.equal(one(db,"select importance_tier from memory_cards where id='c'").importance_tier,'ephemeral')
        const b=one(db,"select * from memory_cards where id='b'")
        assert.equal(b.due_at,1700086400000)
        assert.equal(b.remind_window_end,b.due_at+21600000)
        assert.equal(b.resolution_state,'open')
        assert.equal(one(db,"select count(distinct card_id) n from memory_entity_links where card_id in ('a','b')").n,2)
        for(const table of ['search_docs','memory_entity_links'])
            assert.equal(one(db,"select count(*) n from "+table+" where scope='private_diary'").n,0)
        if(searchMode==='fts5') db.exec("insert into memory_fts(memory_fts,rank) values('integrity-check',1)")
    })
}

const card={id:'visit',scope:'owner',kind:'commitment',body:'明天下午三点一起去复查'}
const state=(db:YueDatabase)=>one(db,"select resolution_state s from memory_cards where id='visit'").s
const unrelated='明天下午三点一起去散步吧'
const reply='复查时带上病历哦'
test('只匹配实际内容，忽略共用时间和语气',()=>{
    assert.deepEqual(mentionedCommitmentIds(unrelated,[card]),[])
    assert.deepEqual(mentionedCommitmentIds(reply,[card]),['visit'])
    assert.deepEqual(mentionedCommitmentIds('陪小林复查',[{...card,body:'陪小林复查'},{id:'b',body:'陪小林散步'}]),['visit'])
})
for(const channel of ['desktop','qq']){
    test(channel+' confirmed mention only',async t=>{
        const h=harness(t),db=h.db
        const desktop=channel==='desktop',asOf=desktop?Date.now():h.clock()
        if(desktop) db.exec("insert into threads values('desktop','owner','desktop',null,0)")
        insertCard(db,{...card,createdAt:asOf-100,dueAt:asOf+3600000})
        const q={principalId:'owner',threadId:desktop?'desktop':id,asOf}
        for(const content of [unrelated,reply]){
            if(desktop) await runChatTurn(db,{...q,asOf:Date.now(),target:'desktop',message:'你好',provider:new MockProvider(()=>({content}))})
            else {
                await h.run(step=>step?[]:[send(content)])
                assert.equal(h.round().delivered,1)
            }
            assert.equal(state(db),content===reply?'mentioned':'open')
            assert.equal(getUpcomingCommitments(db,q).length,content===reply?0:1)
        }
    })
}
test('QQ uncertain receipt leaves reminder open',async t=>{
    const h=harness(t)
    insertCard(h.db,{...card,createdAt:h.clock()-100,dueAt:h.clock()+3600000})
    h.respond(()=>{throw Error('TIMEOUT')})
    await h.run(step=>step?[]:[send(reply)])
    assert.equal(h.writes.length,1)
    assert.equal(state(h.db),'open')
})
test('desktop startup expiry, tiers and owner-only completion',async t=>{
    let s:DesktopService
    t.after(()=>s?.close())
    const dataDir=temp(t),dbPath=join(dataDir,'test.db'),now=Date.now()
    const db=openDatabase(dbPath)
    try{
        migrate(db)
        db.exec(owner)
        const item={...card,createdAt:now-30*86400000,dueAt:now+3600000}
        insertCard(db,item)
        insertCard(db,{...item,id:'hidden',scope:'private_diary'})
        insertCard(db,{...item,id:'past',dueAt:now-86400000})
        insertCard(db,{id:'cold',scope:'owner',kind:'feeling',body:'有点困',importance:.1,createdAt:item.createdAt})
    }finally{db.close()}
    s=new DesktopService({dbPath,dataDir,smoke:true})
    const list=s.listCards()
    assert.equal(list.find(c=>c.id==='cold')?.importanceTier,'ephemeral')
    assert.equal(list.find(c=>c.id==='cold')?.cold,true)
    assert.equal(list.find(c=>c.id==='past')?.resolutionState,'expired')
    assert.deepEqual(s.listCards({state:'upcoming'}).map(c=>[c.id,c.dueAt,c.resolutionState]),[['visit',now+3600000,'open']])
    await s.completeCommitment('visit')
    assert.equal(s.listCards().find(c=>c.id==='visit')?.resolutionState,'done')
    assert.deepEqual(s.listCards({state:'upcoming'}),[])
    for(const key of ['hidden','missing','visit','cold','past','']) await assert.rejects(s.completeCommitment(key),/INVALID_CARD/)
})
