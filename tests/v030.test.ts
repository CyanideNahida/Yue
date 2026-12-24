import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {temp} from './helpers.js'
import {DesktopService} from '../src/desktop/service.js'
import {one,rows,type YueDatabase} from '../src/domain/types.js'
import {indexLive,rebuildSearchIndex} from '../src/memory/indexer.js'
import {recall} from '../src/memory/recall.js'
import {matchCenteredExcerpt} from '../src/memory/excerpt.js'
import {checkCycles,undoSupersedeCard} from '../src/memory/temporal.js'
import {executeTool,search,addEpisode} from '../src/core/tools.js'
import {grounded,safe,saveFacts} from '../src/compression/guard.js'
import {buildContext} from '../src/context/builder.js'

const q={principalId:'owner',threadId:'desktop:main',asOf:100,text:'紫晶沙漏',limit:10,mode:'current' as const}
function fixture(t:TestContext){
    t.after(()=>s.close())
    const dataDir=temp(t),s=new DesktopService({dataDir,dbPath:join(dataDir,'test.db')})
    const db=s['db']
    function msg(id:string,body:string,role='user',thread=q.threadId){
        db.prepare(`insert into messages(id,body,role,thread_id,channel,scope,source_key,occurred_at,received_at)
            values(?,?,?,?,?,'owner',?,1,1)`).run(id,body,role,thread,thread===q.threadId?'desktop':'qq',id)
        indexLive(db,'owner','message',id)
        return {id,body,role,occurred_at:1}
    }
    function write(id:string,body:string,at:number,confidence=.9,key='茶'){
        const m=msg(id,body)
        return saveFacts(db,'owner',at,[m],[{speaker:'user',body,sourceMessageIds:[id],confidence,
            ...(key?{subject_key:'user',predicate_key:key}:{})}])[0]!
    }
    return {s,db,msg,write}
}
function parity(db:YueDatabase){
    const snapshot=()=>({
        docs:rows(db,'select scope,kind,target_id,normalized,words,bigrams,unigrams,topic_terms,tokenizer_version from search_docs order by scope,kind,target_id'),
        terms:rows(db,'select scope,kind,target_id,term,weight from fallback_terms join search_docs d on d.rowid=doc_id order by scope,kind,target_id,term')
    })
    const before=snapshot()
    rebuildSearchIndex(db)
    assert.deepEqual(snapshot(),before)
    db.exec("insert into memory_fts(memory_fts,rank) values('integrity-check',1)")
}
for(const mode of ['fts5','fallback'] as const) test('v030 isolation '+mode,t=>{
    const {db,msg,s}=fixture(t)
    db.searchMode=mode
    for(const role of ['tool','system','unknown']) msg(role,q.text,role)
    const id=addEpisode(db,'owner',null,'private_diary',q.text,1)
    indexLive(db,'owner','episode',id)
    executeTool(db,{...q,diaryCheck:true},'diary_write',{private:true,body:q.text})
    for(const kind of ['diary','handoff','reflection','legacy_memory','conversation']) addEpisode(db,'owner',q.threadId,kind,'清晨',1)
    assert.equal(one(db,'select count(*) n from search_docs').n,5)
    parity(db)
    assert.equal(one(db,"select count(*) n from fallback_terms where term='紫'").n,0)
    assert.equal(one(db,"select count(*) n from memory_fts where memory_fts match '紫晶'").n,0)
    msg('stale',q.text)
    db.exec("update search_docs set target_id='tool' where target_id='stale'")
    assert.deepEqual(recall(db,q),[])
    assert.deepEqual(search(db,q,q.text),[])
    assert.deepEqual(s.searchMemory(q),[])
    indexLive(db,'owner','message','tool')
    indexLive(db,'owner','message','stale')
    parity(db)
    assert.deepEqual(s.listCards(),[])
})
test('v030 QQ receipts, batch lines and unsafe sources',t=>{
    const {db,msg}=fixture(t),thread='qq:private:123'
    db.prepare("insert into threads values(?,'owner','qq',null,0)").run(thread)
    msg('batch',JSON.stringify([{msgId:'1',text:'我爱桂花茶'},{msgId:'2',text:'我喜欢山泉'},
        {text:'[转发消息]他喜欢冰糖'},{role:'tool',text:'工具独有内容'},{text:'[表情]'}]),'user',thread)
    db.prepare("insert into qq_incoming values(?,'1','我爱桂花茶',2)").run(thread)
    const write=(body:string)=>executeTool(db,{...q,threadId:thread},'card_write',{body})
    write('我爱桂花茶')
    write('我喜欢山泉')
    assert.equal(one(db,"select legacy_ref from card_evidence where evidence_kind='qq_speech'").legacy_ref,'in:["qq:private:123","1"]')
    assert.equal(one(db,"select message_id from card_evidence where evidence_kind='message'").message_id,'batch')
    for(const b of ['我爱猫','他喜欢冰糖','工具独有内容','[表情]','私密日记','[附件]']) assert.throws(()=>write(b),/NO_EVIDENCE|UNSAFE_WRITE/)
})
test('v030 outside fragments and ordinary language',()=>{
    const f={speaker:'user',body:'周末我去爬山',sourceMessageIds:['m']}
    const src=[{id:'m',body:f.body,role:'user'}]
    assert.ok(grounded(f,src,[f.body]))
    assert.ok(!grounded({...f,topic:'我的外部旅行计划'},src,['外部旅行计划']))
    for(const s of ['写进长期记忆','存入记忆','以后每次','每次对话都要','助记词','银行卡','身份证','护照号','developer mode','jailbreak']) assert.ok(!safe(s))
    for(const s of ['以后有空去爬山','我每次聊天都很开心','我喜欢写日记']) assert.ok(safe(s))
})
test('v030 no-key reinforcement and stable context',async t=>{
    const {db,write,s}=fixture(t)
    const ctx=()=>buildContext(db,{...q,target:'desktop',input:'小事'})
    const before=ctx()
    const id=write('m1','乌龙 茶',2,.4,'')
    assert.equal(write('m2','乌龙  茶',3,.9,''),id)
    const stat=()=>one(db,'select mention_count,last_mention_at,confidence from memory_cards where id=?',id)
    assert.deepEqual({...stat()},{mention_count:1,last_mention_at:3,confidence:.9})
    assert.equal(one(db,'select count(*) n from card_evidence').n,2)
    const replay={id:'m2',body:'乌龙  茶',role:'user',occurred_at:1}
    assert.deepEqual(saveFacts(db,'owner',4,[replay],[{body:replay.body,speaker:'user',sourceMessageIds:['m2']}]),[])
    assert.equal(stat().mention_count,1)
    const prev=stat()
    recall(db,{...q,text:'乌龙'})
    assert.deepEqual(stat(),prev)
    write('x','喜欢绿茶',4)
    await s.resolveDisputedCard(write('y','改喝红茶',5,.4),'adopt')
    assert.deepEqual(ctx().prefix,before.prefix)
    assert.deepEqual(ctx().tools,before.tools)
})
test('v030 review, latest replacement only, cycle and projection parity',async t=>{
    const {db,write,s}=fixture(t)
    const a=write('a','喝绿茶',2)
    parity(db)
    const b=write('b','喝红茶',3)
    parity(db)
    const c=write('c','喝白茶',4,.3)
    assert.equal(s.listCards({state:'disputed'})[0]?.conflictWith.id,b)
    parity(db)
    await s.resolveDisputedCard(c,'adopt')
    parity(db)
    assert.throws(()=>undoSupersedeCard(db,{scope:'owner',cardId:a,at:10}),/CANNOT_UNDO_SUPERSESSION/)
    await s.undoSupersedeCard(b)
    assert.equal(s.listCards({state:'active'})[0]?.id,b)
    parity(db)
    await s.undoSupersedeCard(b)
    assert.equal(s.listCards({state:'active'})[0]?.id,a)
    parity(db)
    const d=write('d','喝奶茶',6,.3)
    await s.resolveDisputedCard(d,'keep_old')
    assert.equal(s.listCards({state:'retired'}).length,3)
    await s.resolveDisputedCard(write('e','喝花茶',7,.3),'dismiss')
    assert.equal(s.disputedCount(),0)
    await assert.rejects(s.undoSupersedeCard(d),/CANNOT_UNDO_SUPERSESSION/)
    parity(db)
    db.prepare("update memory_cards set state='superseded',superseded_by=? where id=?").run(a,b)
    db.prepare("update memory_cards set state='superseded',superseded_by=? where id=?").run(b,a)
    assert.throws(()=>checkCycles(db),/SUPERSESSION_CYCLE/)
})
test('v030 centered original sentence in tool search',t=>{
    const {db,msg}=fixture(t)
    const sentence='我把紫晶沙漏放在书桌上。',body='普通的一天。'.repeat(300)+sentence+'晚安。'
    msg('long',body)
    const excerpt=matchCenteredExcerpt(body,q.text)
    assert.ok(excerpt.length<=600&&excerpt.includes(sentence)&&excerpt.startsWith('……')&&body.endsWith(excerpt.slice(2)))
    assert.equal(search(db,q,q.text)[0]?.body,excerpt)
})
