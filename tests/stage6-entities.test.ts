import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {temp} from './helpers.js'
import {openDatabase} from '../src/db/open.js'
import {migrate,verifyDatabase} from '../src/db/migrate.js'
import {access,isolated,percentiles,writers} from '../src/eval/benchmark.js'
import {one,rows,type YueDatabase} from '../src/domain/types.js'
import {day} from '../src/domain/time.js'
import {buildContext} from '../src/context/builder.js'
import {insertCard} from '../src/memory/repository.js'
import {rebuildSearchIndex} from '../src/memory/indexer.js'
import {refreshCardDocument} from '../src/memory/search-projection.js'
import {resolveDisputedCard,supersedeCard,undoSupersedeCard} from '../src/memory/temporal.js'
import {entityNeighbors,extractEntities,rebuildEntityGraph} from '../src/memory/entities.js'
import {recallWithTrace,type RecallOptions} from '../src/memory/recall.js'
import {browseTimeline} from '../src/memory/drilldown.js'

const scope='owner',now=access.asOf
const base={scope,kind:'fact',createdAt:Math.min(now,Date.now())-100*day}
const q={...access,text:'准备野餐',mode:'current' as const,limit:4}
function seed(db:YueDatabase){
    insertCard(db,{...base,id:'s',body:'野餐要邀请小林'})
    insertCard(db,{...base,id:'n',body:'小林对花生过敏'})
    rebuildSearchIndex(db)
}
const links=(db:YueDatabase,id:string)=>one(db,'select count(*) n from memory_entity_links where card_id=?',id).n
const ask=(db:YueDatabase,o:RecallOptions={})=>recallWithTrace(db,q,o).selected

test('extract names, kinship, titles, pets, places and mixed subjects without generic or secret labels',()=>{
    const names=(body:string)=>extractEntities(body).map(e=>e.name)
    assert.deepEqual(names('小时 小心 小吃 小米 小区 小事 走路 马路 上班'),[])
    for(const name of ['顾老师','吴总','小夏','阿云','老陈','姑姑','阿姨','老宅','西湖','翠竹村'])
        assert.ok(names('去'+name).includes(name),name)
    assert.ok(names('带上团团去散步').includes('团团'))
    assert.deepEqual(extractEntities('阿云的密码是小林'),[])
    assert.deepEqual(extractEntities('聊天','private_diary','owner'),[])
    assert.deepEqual(extractEntities('测试','ProjectA','Alice').map(e=>e.name),['Alice','ProjectA'])
    assert.equal(names('外婆外婆奶奶妈妈爸爸姑姑舅舅爷爷').length,6)
})

for(const searchMode of ['fts5','fallback'] as const){
    test(searchMode+' pre-011 rollback, backfill and restart',t=>{
        const path=join(temp(t),'old.db')
        let db=openDatabase(path,{searchMode})
        try{
            migrate(db)
            db.exec(`insert into scopes values('owner','yue','owner','owner',0);
                insert into threads values('desktop','owner','desktop',null,0)`)
            seed(db)
            db.exec(`drop trigger memory_cards_entity_invalidate;
                drop table memory_entity_links; drop table memory_entities;
                drop index idx_cards_entity_pending; alter table memory_cards drop column entity_pending;
                drop index idx_messages_scope_thread_time; drop index idx_cards_scope_state_event;
                drop index idx_episodes_scope_kind_time; drop index idx_rollups_scope_thread_time;
                begin`)
            migrate(db)
            assert.equal(links(db,'s'),1)
            db.exec('rollback')
            assert.equal(one(db,"select name from sqlite_master where name='memory_entities'").name,undefined)
            migrate(db)
            db.close()
            db=openDatabase(path,{searchMode})
            migrate(db)
            assert.deepEqual(verifyDatabase(db),{integrityCheck:true,foreignKeyViolations:0})
            const [first,next]=ask(db)
            assert.equal(first?.id,'s')
            assert.equal(next?.id,'n')
            assert.equal(next?.matchSource,'entity')
            assert.equal(next?.via,'entity:小林')
            assert.deepEqual(next?.terms,['小林'])
            assert.ok(first!.rank>next!.rank)
        }finally{db.close()}
    })
    test(searchMode+' scope, creation clock, validity, cooldown, cold trivia and single hop',()=>isolated(searchMode==='fallback',db=>{
        seed(db)
        for(const [id,extra] of Object.entries({
            future:{createdAt:now+day,subjectKey:'未来姓名'},group:{scope:'other'},private:{scope:'private_diary',subjectKey:'绝密姓名'},
            late:{validFrom:now+1},expired:{validTo:now},cold:{importanceTier:'ephemeral' as const}
        })) insertCard(db,{...base,id,body:'小林爱吃草莓',...extra})
        insertCard(db,{...base,id:'second',body:'小李爱吃橘子'})
        db.exec("update memory_cards set body='小林和小李都是同事' where id='n'")
        refreshCardDocument(db,scope,'n')
        rebuildEntityGraph(db,now)
        assert.equal(links(db,'future')+links(db,'private'),0)
        assert.equal(rows(db,"select * from memory_entities where canonical_name in ('未来姓名','绝密姓名') or scope='private_diary'").length,0)
        assert.equal(one(db,"select scope from memory_entity_links where card_id='group'").scope,'other')
        assert.deepEqual(ask(db).map(m=>m.id),['s','n'])
        for(const o of [{currentId:'n'},{visibleCardIds:new Set(['n'])},{recentlyInjectedIds:new Set(['n'])},{recallSecrets:['小林']},{factCap:1}])
            assert.deepEqual(ask(db,o).map(m=>m.id),['s'])
        assert.equal(ask(db,{manual:true,recentlyInjectedIds:new Set(['n'])}).length,3)
        assert.equal(recallWithTrace(db,{...q,limit:1}).selected.length,1)
        assert.equal(links(db,'future'),0)
        recallWithTrace(db,{...q,asOf:now+day})
        assert.equal(links(db,'future'),2)
        assert.deepEqual(ask(db).map(m=>m.id),['s','n'])
    }))
}

test('state changes remove edges immediately, adoption and undo restore only active cards',()=>isolated(false,db=>{
    seed(db)
    const absent=(id:string)=>{
        assert.equal(links(db,id),0)
        assert.ok(!ask(db).some(m=>m.id===id))
    }
    db.exec("update memory_cards set state='disputed' where id='n'")
    absent('n')
    resolveDisputedCard(db,{scope,cardId:'n',action:'adopt',at:now-day})
    assert.equal(ask(db)[1]?.id,'n')
    writers(db).message('m','纠正记录',now)
    supersedeCard(db,{oldId:'n',newCard:{...base,id:'new',body:'小林可以吃花生'},messageIds:['m'],at:now})
    absent('n')
    assert.equal(ask(db)[1]?.id,'new')
    undoSupersedeCard(db,{scope,cardId:'new',at:now})
    absent('new')
    assert.equal(ask(db)[1]?.id,'n')
    db.exec("delete from memory_cards where id='n'")
    absent('n')
}))

test('refresh replaces stale links, rejects forged scope and keeps sensitive text out',()=>isolated(false,db=>{
    seed(db)
    insertCard(db,{...base,id:'x',scope:'other',body:'阿彬去了西湖'})
    assert.throws(()=>db.exec(`insert into memory_entity_links(entity_id,card_id,scope,created_at)
        select entity_id,'x','owner',0 from memory_entities where scope='owner'`),/INVALID_ENTITY_SCOPE/)
    db.exec("update memory_cards set body='阿彬读书' where id='n'")
    refreshCardDocument(db,scope,'n')
    refreshCardDocument(db,scope,'n')
    assert.equal(links(db,'n'),1)
    assert.equal(ask(db).length,1)
    db.exec("update memory_cards set body='阿彬密码是小林' where id='n'")
    refreshCardDocument(db,scope,'n')
    assert.equal(links(db,'n'),0)
}))

test('degree cap and two-neighbor limit',()=>isolated(false,db=>{
    seed(db)
    for(let i=0;i<24;i++){
        insertCard(db,{...base,id:'kid'+i,body:'小林看书'+i})
        if(i===22) assert.equal(ask(db).length,3)
    }
    assert.equal(ask(db).length,1)
}))

test('QQ trace, transparent detail and 100 frozen prefixes',()=>isolated(false,db=>{
    const args={...access,target:'qq-reserved2' as const,threadId:'qq',input:q.text}
    const frozen=buildContext(db,{...args,input:''}).view.prefixHash
    seed(db)
    for(let i=0;i<100;i++){
        const ctx=buildContext(db,{...args,asOf:now+i})
        assert.equal(ctx.view.prefixHash,frozen)
        if(i===0){
            assert.equal(ctx.recalled.find(m=>m.matchSource==='entity')?.via,'entity:小林')
            assert.match(one(db,'select selected_json from recall_traces order by id desc limit 1').selected_json,/entity:小林/)
        }
    }
}))

test('10k indexed cards: time just the extra graph work and the full seven-day timeline',()=>isolated(false,db=>{
    seed(db)
    const w=writers(db)
    db.exec('begin')
    db.exec(`with recursive n(i) as (values(1) union all select i+1 from n where i<9998)
        insert into memory_cards(id,scope,kind,body,topic,created_at,updated_at,source_digest)
        select 'c'||i,'owner','fact','普通记录','事项'||i,${now}-i*3000000,${now},'d' from n`)
    for(let i=0;i<10000;i++) w.message('m'+i,'记录',now-i*3000000)
    db.exec('commit')
    rebuildEntityGraph(db,now)
    db.exec('analyze')
    const seeds=ask(db).slice(0,1)
    const hops=[],days=[]
    for(let i=0;i<48;i++){
        const start=performance.now()
        const extra=entityNeighbors(db,scope,'desktop',now,q.text,seeds,{},false,2,new Set())
        const mid=performance.now()
        const timeline=browseTimeline(db,{...access,asOf:now-i*day})
        hops.push(mid-start)
        days.push(performance.now()-mid)
        assert.equal(extra[0]?.id,'n')
        assert.ok(timeline.length)
    }
    const hop=percentiles(hops),timeline=percentiles(days)
    console.log('Stage6-10k',JSON.stringify({hop,timeline}))
    assert.ok(hop.p95ms<5)
    assert.ok(timeline.p95ms<50)
}))
