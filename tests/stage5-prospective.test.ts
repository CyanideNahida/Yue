import test from 'node:test'
import assert from 'node:assert/strict'
import {access,isolated,writers} from '../src/eval/benchmark.js'
import {one,rows} from '../src/domain/types.js'
import {day,shanghai} from '../src/domain/time.js'
import {migrate,verifyDatabase} from '../src/db/migrate.js'
import {insertCard} from '../src/memory/repository.js'
import {rebuildSearchIndex} from '../src/memory/indexer.js'
import {recall} from '../src/memory/recall.js'
import {buildContext} from '../src/context/builder.js'
import {saveFacts} from '../src/compression/guard.js'
import {parseRelativeDateWindow as window,parseDueAt,getUpcomingCommitments,markCommitmentState,expireOverdueCommitments} from '../src/memory/prospective.js'

const now=access.asOf,h=3600000,scope='owner'
const base={scope,kind:'commitment',body:'去医院复查',createdAt:now-day,eventAt:now+14*h}
const q=(text:string)=>({...access,text,mode:'current' as const,limit:8})

test('Beijing calendar days, offsets and weekday boundaries',()=>{
    const today=shanghai('2026-12-24')
    for(const [delta,words] of [
        [0,'今天 今早 今晚 周四'],[1,'明天 明早 明晚 这周五 本周五'],[2,'后天 两天后'],
        [3,'大后天 三天后 星期日 礼拜天 周7'],[4,'下周一'],[6,'周三 下周三'],
        [7,'7天后'],[11,'十一天以后'],[30,'三十天后'],[60,'60天以后']
    ] as const) for(const word of words.split(' ')){
        const start=today+delta*day
        assert.deepEqual(window(word,now),{start,end:start+day},word)
    }
    for(const word of ['61天后','三十一天后','0天后','上周五','没有日期']) assert.equal(window(word,now),undefined)
    assert.equal(window('今天',today-1)?.start,today-day)
    assert.equal(window('周一',shanghai('2024-12-29'))?.start,shanghai('2024-12-30'))
})
test('Beijing leap February and new year',()=>{
    assert.deepEqual(window('下月初',now),{start:shanghai('2027-01-01'),end:shanghai('2027-01-06')})
    for(const [year,d] of [[2024,27],[2025,26]] as const)
        assert.deepEqual(window('月底',shanghai(year+'-02-01')),{start:shanghai(year+'-02-'+d),end:shanghai(year+'-03-01')})
})
test('due time and invalid dates',()=>{
    for(const [word,time] of [['周五八点','08:00'],['周五早上八点','08:00'],['明天下午3点半','15:30'],['明晚八点','20:00'],
        ['2026-12-25 09:00','09:00'],['明天','09:00']] as const)
        assert.equal(parseDueAt(word,now),shanghai('2026-12-25',time))
    for(const word of ['八点','昨天','2025-02-29','明天25:00']) assert.equal(parseDueAt(word,now),undefined)
})
test('compression resolves speech time before normalization, no past reminders',()=>isolated(false,db=>{
    const body='大后天下午三点半去医院'
    writers(db).message('m',body,now)
    saveFacts(db,scope,now+day,rows(db,'select * from messages'),[{speaker:'user',kind:'event',body,sourceMessageIds:['m']}])
    const due=shanghai('2026-12-27','15:30')
    assert.deepEqual(Object.values(one(db,'select event_at,due_at,remind_window_start,remind_window_end from memory_cards')),[due,due,due-36*h,due+6*h])
    insertCard(db,{id:'past',scope,kind:'event',body:'今天早上八点',createdAt:now})
    insertCard(db,{id:'next',scope,kind:'event',body:'明早八点',createdAt:now})
    assert.equal(one(db,"select due_at from memory_cards where id='past'").due_at,null)
    assert.deepEqual(Object.values(one(db,"select due_at,remind_window_start from memory_cards where id='next'")),[now+14*h,now])
}))

for(const fallback of [false,true]){
    test('010 upgrades 009 once and preserves projections, fallback='+fallback,()=>isolated(fallback,db=>{
        for(const id of ['active','old','retired','fact']) insertCard(db,{...base,id,kind:id==='fact'?'fact':'event',eventAt:id==='old'?now-2*day:base.eventAt})
        rebuildSearchIndex(db)
        db.exec("update memory_cards set state='retired' where id='retired'; drop index idx_cards_prospective")
        for(const col of ['resolution_state','remind_window_end','remind_window_start','due_at']) db.exec('alter table memory_cards drop column '+col)
        const before=rows(db,'select * from search_docs order by rowid')
        migrate(db)
        assert.deepEqual(Object.values(one(db,"select due_at,remind_window_start,remind_window_end,resolution_state from memory_cards where id='active'")),[now+14*h,now-22*h,now+20*h,'open'])
        assert.equal(one(db,"select resolution_state from memory_cards where id='retired'").resolution_state,'done')
        assert.equal(one(db,'select count(*) n from memory_cards where due_at is null').n,2)
        markCommitmentState(db,{scope,cardId:'active',state:'mentioned',at:now})
        migrate(db)
        assert.equal(one(db,"select resolution_state from memory_cards where id='active'").resolution_state,'mentioned')
        assert.deepEqual(rows(db,'select * from search_docs order by rowid'),before)
        assert.deepEqual(verifyDatabase(db),{integrityCheck:true,foreignKeyViolations:0})
    }))
    test('upcoming order, access and terminal states, fallback='+fallback,()=>isolated(fallback,db=>{
        for(const id of ['b','a','important']) insertCard(db,{...base,id,importance:id==='important'?1:.5})
        for(const scope of ['private_diary','other']) insertCard(db,{...base,id:scope,scope})
        insertCard(db,{...base,id:'future',createdAt:now+1,validFrom:now-1,remindWindowStart:now})
        insertCard(db,{...base,id:'far',eventAt:now+3*day,remindWindowStart:now})
        insertCard(db,{...base,id:'early',remindWindowStart:now+1})
        insertCard(db,{...base,id:'late',remindWindowEnd:now-1})
        insertCard(db,{...base,id:'inactive'})
        db.exec("update memory_cards set state='superseded' where id='inactive'")
        const ids=()=>getUpcomingCommitments(db,access,{limit:20}).map(r=>r.id)
        assert.deepEqual(ids(),['important','a'])
        assert.deepEqual(getUpcomingCommitments(db,access,{windowMs:h}),[])
        assert.throws(()=>getUpcomingCommitments(db,{...access,principalId:'guest'}),/ACCESS_DENIED/)
        const mark=(cardId:string,state:'mentioned'|'done',s=scope)=>markCommitmentState(db,{scope:s,cardId,state,at:now})
        for(const id of ['future','inactive','private_diary']) assert.equal(mark(id,'done',id==='private_diary'?id:scope),0)
        assert.equal(mark('important','mentioned'),1)
        assert.equal(mark('important','mentioned'),0)
        assert.equal(mark('a','done'),1)
        assert.deepEqual(ids(),['b'])
        assert.equal(expireOverdueCommitments(db,scope,now),1)
        assert.equal(expireOverdueCommitments(db,scope,now),0)
        assert.equal(one(db,"select resolution_state from memory_cards where id='late'").resolution_state,'expired')
        assert.equal(expireOverdueCommitments(db,'private_diary',now+day),0)
        assert.deepEqual(getUpcomingCommitments(db,{...access,asOf:now+20*h+1}),[])
    }))
    test('schedule recall and context independent of lexical index, fallback='+fallback,()=>isolated(fallback,db=>{
        insertCard(db,{...base,id:'tomorrow'})
        insertCard(db,{...base,id:'wed',kind:'event',eventAt:shanghai('2026-12-30'),body:'下周三寄包裹'})
        db.exec("update memory_cards set due_at=null where id='wed'")
        for(const resolutionState of ['mentioned','done','expired'] as const) insertCard(db,{...base,id:resolutionState,resolutionState})
        for(const scope of ['private_diary','other']) insertCard(db,{...base,id:scope,scope})
        insertCard(db,{...base,id:'future',createdAt:now+1,validFrom:now-day})
        insertCard(db,{...base,id:'inactive'})
        db.exec("update memory_cards set state='superseded' where id='inactive'")
        const ids=(text:string)=>recall(db,q(text)).map(r=>r.id)
        assert.deepEqual(ids('明天有什么要注意的'),['tomorrow'])
        rebuildSearchIndex(db)
        assert.deepEqual(ids('明天有什么要注意的'),['tomorrow'])
        for(const text of ['下周三','下周三有什么安排']) assert.deepEqual(ids(text),['wed'])
        for(const text of ['后天安排','明天天气如何','明天见','下周三股票价格','下周三天气']) assert.deepEqual(ids(text),[])
        assert.match(buildContext(db,{...access,target:'desktop',input:'下周三安排'}).tailNote,/寄包裹/)
    }))
}
test('100 advancing turns with reminder transitions keep identical prefix, QQ and diary boundaries',()=>isolated(false,db=>{
    insertCard(db,{...base,id:'test',body:'复查 SECRET'})
    const args={...access,target:'desktop' as const,input:'你好',recallSecrets:['SECRET']}
    const hashes=new Set<string>()
    for(let i=0;i<100;i++){
        const {prefix,view,tailNote}=buildContext(db,{...args,asOf:now+i*h})
        hashes.add(view.prefixHash)
        assert.doesNotMatch(JSON.stringify(prefix),/近期安排|复查/)
        assert.equal(tailNote.includes('近期安排'),i<=20)
        assert.doesNotMatch(tailNote,/SECRET/)
    }
    assert.equal(hashes.size,1)
    const qq={...args,target:'qq-reserved2' as const,threadId:'qq',input:'[]'}
    const ctx=buildContext(db,qq)
    assert.match(ctx.tailNote,/【近期安排】/)
    assert.doesNotMatch(JSON.stringify(ctx.prefix)+ctx.tailNote,/SECRET/)
    assert.doesNotMatch(buildContext(db,{...qq,diaryCheck:true}).tailNote,/复查/)
    assert.doesNotMatch(buildContext(db,{...qq,target:'qq-group',principalId:'guest',threadId:'group'}).tailNote,/复查/)
}))
