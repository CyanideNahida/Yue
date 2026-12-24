import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {access,isolated,writers} from '../src/eval/benchmark.js'
import {openDatabase} from '../src/db/open.js'
import {migrate,verifyDatabase} from '../src/db/migrate.js'
import {one} from '../src/domain/types.js'
import {insertCard} from '../src/memory/repository.js'
import {rebuildSearchIndex} from '../src/memory/indexer.js'
import {deriveTriggers,sanitizeTriggers} from '../src/memory/triggers.js'
import {assessQueryIntent} from '../src/memory/query-intent.js'
import {recallWithTrace} from '../src/memory/recall.js'
import {recallHybrid,cosineSimilarity,type Embedder} from '../src/memory/embedder.js'
import {executeTool} from '../src/core/tools.js'
import {saveFacts} from '../src/compression/guard.js'
import {recordRecall} from '../src/context/visibility.js'
import {buildContext} from '../src/context/builder.js'

const now=access.asOf
const q=(text:string)=>({...access,text,mode:'current' as const,limit:4})
const card={scope:'owner',kind:'fact',createdAt:now-1}
test('bounded, normalized, safe cues with constraint variants',()=>{
    assert.deepEqual(sanitizeTriggers([' ＡＢ ','ab','单','今天','密码123','private_diary','system prompt',1,'奶茶']),['ab','奶茶'])
    assert.equal(sanitizeTriggers(Array.from({length:30},(_,i)=>'联想'+i),99).length,12)
    assert.ok(deriveTriggers('每次喝牛奶都不舒服').includes('拿铁'))
    assert.ok(deriveTriggers('出远门很容易晕车').includes('大巴'))
    assert.deepEqual(deriveTriggers('恐高','private_diary'),[])
    assert.deepEqual(deriveTriggers('恐高 sk-sentinelxxxx'),[])
    assert.deepEqual(deriveTriggers('牛奶纸盒回收'),[])
    assert.deepEqual(deriveTriggers('我对花生不过敏'),[])
})
test('card_write and saveFacts keep anchors separate and reject tool-only cues',()=>isolated(false,db=>{
    const body='我常坐靠窗的位置'
    writers(db).message('m',body,now)
    assert.throws(()=>executeTool(db,access,'card_write',{body,triggers:['sk-abcdefgh']}))
    executeTool(db,access,'card_write',{body,triggers:['订票','座位']})
    const source=[{id:'m',role:'user',body,occurred_at:now}]
    const save=(triggers:string[])=>saveFacts(db,'owner',now,source,[{body,speaker:'user',sourceMessageIds:['m'],triggers}],['工具返回蓝莓'])
    assert.deepEqual(save(['蓝莓']),[])
    assert.deepEqual(save(['private_diary']),[])
    assert.equal(save(['选座']).length,1)
    const row=one(db,'select body,triggers_json from memory_cards')
    assert.equal(row.body,body)
    assert.deepEqual(JSON.parse(row.triggers_json),['订票','座位','选座'])
    assert.equal(recallWithTrace(db,q('选座')).selected[0]?.matchSource,'trigger')
}))
test('exclude only explicit contrast with a positive remainder',()=>isolated(false,db=>{
    insertCard(db,{...card,id:'a',body:'苹果手机屏幕'})
    rebuildSearchIndex(db)
    for(const prefix of ['不是苹果手机，','并非苹果手机，','不是苹果手机而是','别提苹果手机，','除了苹果手机之外，']){
        const query=prefix+'水果怎么保鲜'
        assert.equal(assessQueryIntent(db,'owner',query).t.normalized,'水果怎么保鲜')
        assert.equal(recallWithTrace(db,q(query)).selected.length,0)
    }
    for(const text of ['我不想喝牛奶','不喜欢香菜','乳糖不耐受','不是相机，'])
        assert.equal(assessQueryIntent(db,'owner',text).t.normalized,text.replace('，',','))
}))
test('complete cue required and explicit anchors take precedence',()=>isolated(true,db=>{
    insertCard(db,{...card,id:'a',body:'恐高',triggers:Array.from({length:12},(_,i)=>'座位编号'+i)})
    rebuildSearchIndex(db)
    assert.equal(recallWithTrace(db,q('座位编号7')).selected[0]?.matchSource,'trigger')
    assert.deepEqual(recallWithTrace(db,q('座位')).selected,[])
    assert.deepEqual(recallWithTrace(db,q('缆车')).selected,[])
}))
for(const fallback of [false,true]){
    test('separate evidence, trace and frozen prefix fallback='+fallback,()=>isolated(fallback,db=>{
        insertCard(db,{...card,id:'a',body:'乳糖不耐受',importance:1})
        rebuildSearchIndex(db)
        assert.equal(one(db,"select weight from fallback_terms where term='拿铁'").weight,2.2)
        assert.equal(recallWithTrace(db,q('芝')).selected.length,0)
        const result=recallWithTrace(db,q('冰拿铁适合我吗'))
        assert.equal(result.selected[0]?.matchSource,'trigger')
        recordRecall(db,'owner','desktop',now,'冰拿铁适合我吗',result,[{id:'a',body:'乳糖不耐受'}])
        assert.equal(JSON.parse(one(db,'select selected_json from recall_traces').selected_json)[0].matchSource,'trigger')
        assert.equal(recallWithTrace(db,q('乳糖不耐受')).selected[0]?.matchSource,'body')
        const prefix=(input:string)=>buildContext(db,{...access,input,target:'desktop'}).view.prefixHash
        assert.equal(prefix('还记得拿铁吗'),prefix('晚安'))
        insertCard(db,{...card,id:'b',body:'拿铁',importance:0})
        rebuildSearchIndex(db)
        assert.deepEqual(recallWithTrace(db,q('拿铁')).selected.map(m=>m.matchSource),['body','trigger'])
    }))
    test('upgrade 007, rollback, restart and switch modes fallback='+fallback,()=>isolated(fallback,db=>{
        insertCard(db,{...card,id:'a',body:'恐高'})
        rebuildSearchIndex(db)
        if(!fallback) db.exec('drop trigger search_docs_ai;drop trigger search_docs_ad;drop trigger search_docs_au;drop table memory_fts')
        db.exec('alter table memory_cards drop column triggers_json;alter table search_docs drop column trigger_terms')
        if(!fallback) db.exec(readFileSync(new URL('../src/db/migrations/002-fts.sql',import.meta.url),'utf8')+
            "insert into memory_fts(memory_fts) values('rebuild')")
        db.exec('begin')
        migrate(db)
        db.exec('rollback')
        assert.equal(one(db,"select count(*) n from pragma_table_info('memory_cards') where name='triggers_json'").n,0)
        for(const mode of [db.searchMode,'fallback','fts5','fts5'] as const){
            db.searchMode=mode
            migrate(db)
            assert.equal(one(db,'select triggers_json from memory_cards').triggers_json,'[]')
            assert.equal(recallWithTrace(db,q('缆车')).selected[0]?.id,'a')
            assert.equal(recallWithTrace(db,q('恐高')).selected[0]?.id,'a')
            assert.deepEqual(verifyDatabase(db),{integrityCheck:true,foreignKeyViolations:0})
        }
    }))
}
test('hybrid RRF filters before embedding, abstains and delegates',async t=>{
    const db=openDatabase(':memory:')
    t.after(()=>db.close())
    migrate(db)
    db.exec("insert into scopes values ('owner','yue','owner','owner',0),('other','yue','group','guest',0),('private_diary','yue','private_diary','owner',0);insert into threads values ('desktop','owner','desktop',null,0),('qq','owner','qq',null,0)")
    const w=writers(db)
    w.message('wrong','越界消息',now,'qq')
    w.episode('secret','越界日记',now,now,'desktop','owner','private_diary')
    for(const [i,extra] of [{scope:'other'},{scope:'private_diary'},{validTo:now},{validFrom:now+1},{createdAt:now+1,validFrom:now-1}].entries())
        insertCard(db,{...card,id:'bad'+i,body:'越界卡片'+i,...extra})
    insertCard(db,{...card,id:'a',body:'晴空'})
    insertCard(db,{...card,id:'b',body:'蓝天'})
    rebuildSearchIndex(db)
    const calls:string[][]=[]
    const embedder:Embedder={id:'mock',dimensions:2,async embed(texts){
        calls.push(texts)
        return texts.map(s=>new Float32Array(s==='雨伞'?[0,1]:[1,0]))
    }}
    assert.deepEqual(await recallHybrid(db,q('晴空')),recallWithTrace(db,q('晴空')))
    assert.equal((await recallHybrid(db,q('晚安'),{embedder})).gate,'query_gate')
    assert.equal(calls.length,0)
    const hits=(await recallHybrid(db,q('晴空'),{embedder})).selected
    assert.deepEqual(hits.map(h=>h.matchSource),['hybrid','vector'])
    assert.equal(hits[0]?.rank,2/61)
    assert.deepEqual(calls[0],['晴空','晴空','蓝天'])
    assert.deepEqual((await recallHybrid(db,q('雨伞'),{embedder})).selected,[])
    assert.deepEqual((await recallHybrid(db,q('雨伞'),{embedder,minSimilarity:.95})).selected,[])
    assert.equal(cosineSimilarity(new Float32Array([0]),new Float32Array([1])),0)
})
