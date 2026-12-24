import test from 'node:test'
import assert from 'node:assert/strict'
import {access,isolated,writers} from '../src/eval/benchmark.js'
import {noise,prefix} from '../src/eval/scale.js'
import {migrate,verifyDatabase} from '../src/db/migrate.js'
import {openDatabase} from '../src/db/open.js'
import {one,rows} from '../src/domain/types.js'
import {day} from '../src/domain/time.js'
import {insertCard} from '../src/memory/repository.js'
import {classifyTier,reinforceCard,retentionProfile} from '../src/memory/retention.js'
import {rebuildSearchIndex} from '../src/memory/indexer.js'
import {recall,recallWithTrace} from '../src/memory/recall.js'
import {recallHybrid} from '../src/memory/embedder.js'
import {browseTimeline,catalogSearch,expandMemory} from '../src/memory/drilldown.js'
import {dateOf,saveFacts} from '../src/compression/guard.js'

const now=access.asOf,scope='owner',createdAt=now-120*day
const q=(text:string)=>({...access,text,mode:'current' as const,limit:3})
const card={scope,createdAt,id:'ramen',kind:'other',importance:.2,body:'桥边那碗味噌拉面'}
const fields='importance_tier,stability_days,last_reinforced_at,reinforce_count'

for(const fallback of [false,true]){
    test('009 backfills 008 without changing content or search, fallback='+fallback,()=>isolated(fallback,db=>{
        const cases:[string,number,boolean,string,number][]=[
            ['persona',0,false,'core',365],['other',.1,true,'core',365],
            ['fact',.75,false,'core',365],['preference',.9,false,'core',365],
            ['fact',.74,false,'normal',180],['preference',.5,false,'normal',120],
            ['other',.45,false,'normal',14],['feeling',.5,false,'normal',10],
            ['commitment',.2,false,'normal',90],['event',.1,false,'normal',21],
            ['other',.44,false,'ephemeral',10],['feeling',.1,false,'ephemeral',10]
        ]
        cases.forEach(([kind,importance,pinned],i)=>insertCard(db,{...card,id:String(i),kind,importance,pinned,body:'拉面记录'+i}))
        rebuildSearchIndex(db)
        for(const name of fields.split(',')) db.exec('alter table memory_cards drop column '+name)
        db.prepare("update memory_cards set last_mention_at=? where id='0'").run(now)
        const before=rows(db,'select * from memory_cards order by id')
        db.exec('begin')
        migrate(db)
        db.exec('rollback')
        assert.deepEqual(rows(db,'select * from memory_cards order by id'),before)
        migrate(db)
        cases.forEach(([kind,importance,pinned,importanceTier,stabilityDays],i)=>{
            assert.deepEqual(classifyTier({kind,importance,pinned}),{importanceTier,stabilityDays})
            const row=one(db,'select '+fields+' from memory_cards where id=?',String(i))
            assert.deepEqual(Object.values(row),[importanceTier,stabilityDays,i?createdAt:now,0])
        })
        db.exec("update memory_cards set stability_days=888 where id='1'")
        migrate(db)
        assert.equal(one(db,"select stability_days from memory_cards where id='1'").stability_days,888)
        assert.deepEqual(rows(db,'select '+Object.keys(before[0]!).join(',')+' from memory_cards order by id'),before)
        assert.ok(recall(db,q('拉面记录')).length)
        assert.deepEqual(verifyDatabase(db),{integrityCheck:true,foreignKeyViolations:0})
    }))
    test('cold trivia remains accessible by question, catalog and timeline, fallback='+fallback,()=>isolated(fallback,db=>{
        insertCard(db,card)
        insertCard(db,{...card,id:'core',kind:'preference',body:'拉面不要香菜',importance:.9,createdAt:now-365*day})
        writers(db).message('original','桥边那碗味噌拉面好吃',createdAt)
        writers(db).link(card.id,'original')
        rebuildSearchIndex(db)
        assert.equal(recall(db,q('拉面'))[0]?.id,'core')
        assert.ok(recall(db,q('还记得桥边那碗味噌拉面吗')).some(h=>h.id===card.id))
        assert.equal(catalogSearch(db,access,{text:'味噌拉面',kind:'card'})[0]?.id,card.id)
        const date=dateOf(createdAt)
        const id=browseTimeline(db,access,{fromDate:date,toDate:date})[0]?.cards[0].id
        assert.equal(id,card.id)
        assert.equal(expandMemory(db,access,{id}).messages[0]?.id,'original')
        assert.ok(!recall(db,{...q('味噌拉面'),asOf:createdAt-1}).length)
    }))
}

test('retention floors, overrides and cold threshold',()=>{
    const row={kind:'other',importance:.2,time:createdAt}
    assert.equal(retentionProfile(row,now).retention,2**-12)
    assert.equal(retentionProfile(row,now).multiplier,.35)
    assert.equal(retentionProfile(row,createdAt+15*day).cold,false)
    assert.equal(retentionProfile(row,createdAt+16*day).cold,true)
    for(const opt of [{manual:true},{explicit:true},{dateScoped:true}])
        assert.equal(retentionProfile(row,now,opt).multiplier,1)
    assert.equal(retentionProfile({...row,kind:'preference'},now).retention,.5)
    assert.equal(retentionProfile({...row,importance_tier:'core'},now,{halfLifeDays:1}).retention,.65)
    for(const permanent of [{pinned:1},{kind:'persona'}])
        assert.equal(retentionProfile({...row,...permanent},now).retention,1)
    assert.deepEqual(classifyTier({...card,importanceTier:'normal',stabilityDays:77}),{importanceTier:'normal',stabilityDays:77})
})

test('20 rounds of lexical, traced and hybrid recall never write',async t=>{
    const db=openDatabase(':memory:')
    t.after(()=>db.close())
    migrate(db)
    db.exec(`insert into scopes values ('owner','yue','owner','owner',0);
        insert into threads values ('desktop','owner','desktop',null,0)`)
    insertCard(db,card)
    rebuildSearchIndex(db)
    const read=()=>one(db,'select '+fields+',total_changes() from memory_cards')
    const before=read()
    const embedder={id:'mock',dimensions:1,async embed(texts:string[]){return texts.map(()=>new Float32Array([1]))}}
    db.exec('pragma query_only=on')
    for(let i=0;i<20;i++){
        assert.equal(recall(db,q('味噌拉面'))[0]?.id,card.id)
        assert.equal(recallWithTrace(db,q('味噌拉面')).selected[0]?.id,card.id)
        assert.equal((await recallHybrid(db,q('味噌拉面'),{embedder})).selected[0]?.matchSource,'hybrid')
    }
    assert.deepEqual(read(),before)
})

test('a later promotion cannot boost a past query',()=>isolated(false,db=>{
    insertCard(db,card)
    rebuildSearchIndex(db)
    const query={...q('味噌拉面'),asOf:now-10*day}
    const before=recall(db,query)
    for(let i=2;i>=0;i--) reinforceCard(db,{scope,cardId:card.id,at:now-i*day,reason:'user_remention'})
    assert.deepEqual(recall(db,query),before)
    assert.ok(recall(db,q('味噌拉面'))[0]!.score>before[0]!.score)
}))

test('only new user evidence reinforces, spaced repeats grow faster and promote',()=>isolated(false,db=>{
    insertCard(db,{...card,kind:'fact'})
    const read=()=>one(db,'select '+fields+' from memory_cards')
    function mention(id:string,at:number,speaker='user'){
        const source=[{id,role:speaker,body:card.body,occurred_at:at}]
        saveFacts(db,scope,at,source,[{body:card.body,speaker,sourceMessageIds:[id]}])
    }
    const at=createdAt+3600000
    writers(db).message('first',card.body,at)
    mention('first',at)
    mention('first',at)
    assert.equal(read().stability_days,189)
    writers(db).message('reply',card.body,at)
    db.exec("update messages set role='assistant' where id='reply'")
    mention('reply',at,'assistant')
    assert.equal(read().reinforce_count,1)
    writers(db).message('later',card.body,now)
    mention('later',now)
    assert.equal(read().stability_days,189*1.6)
    reinforceCard(db,{scope,cardId:card.id,at:now,reason:'adopted_in_reply'})
    assert.deepEqual(Object.values(read()),['core',365,now,3])
}))

test('spacing required for ephemeral promotion and writes stay scoped',()=>isolated(true,db=>{
    insertCard(db,card)
    insertCard(db,{...card,id:'secret',scope:'private_diary'})
    const reinforce=(at:number,s=scope,cardId=card.id)=>reinforceCard(db,{scope:s,cardId,at,reason:'user_remention'})
    assert.equal(reinforce(now,'private_diary','secret'),false)
    assert.equal(reinforce(now,'other'),false)
    reinforce(createdAt+1)
    reinforce(createdAt)
    const read=()=>one(db,"select "+fields+" from memory_cards where id='ramen'")
    assert.deepEqual(Object.values(read()),['ephemeral',10*1.05*1.05,createdAt+1,2])
    reinforce(now)
    assert.deepEqual(Object.values(read()),['normal',45,now,3])
    db.exec("update memory_cards set state='retired'")
    assert.equal(reinforce(now),false)
}))

test('one-year core recall survives both chatter volumes',()=>{
    for(const n of [3000,5000]) assert.ok(noise(n).coreHitAt3>=.9)
})
test('100 turns keep the frozen prefix identical',()=>{
    const r=prefix()
    assert.deepEqual([r.turns,r.prefixDriftCount,r.prefixStabilityRate],[100,0,1])
})
