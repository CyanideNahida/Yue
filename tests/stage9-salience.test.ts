import test from 'node:test'
import assert from 'node:assert/strict'
import {memory,q} from './helpers.js'
import {migrate} from '../src/db/migrate.js'
import {saveFacts} from '../src/compression/guard.js'
import {one,rows} from '../src/domain/types.js'
import {shanghai} from '../src/domain/time.js'
import {classifySalience,afterglowBonus,warmRetrospective} from '../src/memory/salience.js'
import {rank} from '../src/memory/rank.js'
import {insertCard} from '../src/memory/repository.js'
import {recentOwnerMoments} from '../src/adapters/snowluma/manager.js'
import {buildContext} from '../src/context/builder.js'

const date='2026-12-25和你过节约会好开心',work='2026-12-26我加班'
const night=shanghai('2026-12-25','22:00'),now=shanghai('2026-12-26','08:00')
const hour=3600000

test('012 upgrades existing rows once, skips diary and enforces both enums',t=>{
    const db=memory(t)
    db.exec(`drop index idx_cards_salience;
        alter table memory_cards drop column salience;
        alter table memory_cards drop column ttl_kind;
        insert into scopes values('private_diary','yue','private_diary','p',0);
        create trigger no_diary_update before update on memory_cards when old.scope='private_diary'
        begin select raise(abort,'diary touched'); end;`)
    const add=db.prepare("insert into memory_cards(id,scope,kind,body,created_at,updated_at,source_digest) values(?,?,'event',?,1,1,'test')")
    add.run('date','s',date)
    add.run('work','s',work)
    add.run('private','private_diary',date)
    migrate(db)
    const meta=(id:string)=>({...one(db,'select salience,ttl_kind from memory_cards where id=?',id)})
    assert.deepEqual(meta('date'),{salience:'milestone',ttl_kind:'permanent'})
    assert.deepEqual(meta('work'),{salience:'routine',ttl_kind:'transient_3d'})
    assert.deepEqual(meta('private'),{salience:'routine',ttl_kind:'permanent'})
    for(const col of ['salience','ttl_kind'])
        assert.throws(()=>db.exec(`update memory_cards set ${col}='invalid' where id='work'`),/CHECK/)
    db.exec("update memory_cards set salience='care',ttl_kind='seasonal_30d' where id='work'")
    migrate(db)
    assert.deepEqual(meta('work'),{salience:'care',ttl_kind:'seasonal_30d'})
})

test('explicit metadata, protected lifetimes and everyday states',()=>{
    const event={kind:'event',body:'今晚早睡'}
    for(const body of ['今天加班','明天加班','堵车','刚吃完','今晚早睡','今天午饭吃面','好累'])
        assert.deepEqual(classifySalience({...event,body}),{salience:'routine',ttlKind:'transient_3d'})
    for(const body of ['抱抱','好开心','想你','最喜欢你','抱着睡'])
        assert.deepEqual(classifySalience({kind:'feeling',body}),{salience:'high_warmth',ttlKind:'seasonal_30d'})
    for(const body of ['对花生过敏','忌口','不喜欢被催'])
        assert.deepEqual(classifySalience({...event,body,ttlKind:'transient_3d'}),{salience:'care',ttlKind:'permanent'})
    assert.equal(classifySalience({...event,body:'胃疼不舒服'}).salience,'care')
    assert.equal(classifySalience({...event,body:'第一次加班'}).salience,'routine')
    assert.equal(classifySalience({...event,body:'一起跨年'}).salience,'milestone')
    assert.equal(classifySalience({...event,pinned:true,body:'抱抱'}).salience,'milestone')
    assert.equal(classifySalience({...event,body:'接下来两周加班'}).ttlKind,'seasonal_30d')
    for(const input of [{pinned:true},{kind:'persona'},{kind:'preference'},{importanceTier:'core' as const},{salience:'milestone'}])
        assert.equal(classifySalience({...event,...input,ttlKind:'transient_3d'}).ttlKind,'permanent')
    assert.deepEqual(classifySalience({...event,salience:'care',ttlKind:'seasonal_30d'}),{salience:'care',ttlKind:'seasonal_30d'})
    assert.deepEqual(classifySalience({...event,salience:[],ttlKind:42}),classifySalience(event))
})

test('grounded compression accepts optional salience and infers absent or invalid metadata',t=>{
    const db=memory(t)
    const add=db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values(?,'s','t','desktop','user',?,?,?,?)")
    const facts=['河边散步','和你一起跨年','今天加班'].map((body,i)=>{
        const id='m'+i
        add.run(id,id,body,night,night)
        return {speaker:'user',kind:'event',sourceMessageIds:[id],body,
            ...[{salience:'high_warmth'},{},{salience:'unknown',ttlKind:'invalid'}][i]}
    })
    const ids=saveFacts(db,'s',now,rows(db,'select * from messages'),facts)
    assert.deepEqual(ids.map(id=>Object.values(one(db,'select salience,ttl_kind from memory_cards where id=?',id))),
        [['high_warmth','seasonal_30d'],['milestone','permanent'],['routine','transient_3d']])
})

test('afterglow decays on event time and never borrows future warmth',()=>{
    const base={kind:'event',created_at:night,body:date}
    for(const [salience,max] of [['milestone',.08],['high_warmth',.05]] as const){
        const row={...base,salience}
        assert.equal(afterglowBonus(row,night),max)
        assert.equal(afterglowBonus({...row,event_at:night-36*hour},night),max/2)
        for(const h of [72,73]) assert.equal(afterglowBonus({...row,valid_from:night-h*hour},night),0)
        assert.equal(afterglowBonus({...row,event_at:now+1},now),0)
        assert.ok(rank(row,now,.5,0)>rank({...row,salience:'routine'},now,.5,0))
    }
    assert.equal(afterglowBonus(base,night),.08)
    assert.equal(afterglowBonus({salience:'milestone'},now),0)
    assert.equal(afterglowBonus({salience:'care',time:now},now),0)
})

test('morning wake prioritizes the shared date, rejecting stale validity and future events',t=>{
    const db=memory(t)
    db.exec("insert into scopes values('owner','yue','owner','owner',0)")
    const card={scope:'owner',kind:'event',body:date,createdAt:night}
    insertCard(db,{...card,id:'date'})
    insertCard(db,{...card,id:'work',body:work,createdAt:now-1})
    insertCard(db,{...card,id:'future',eventAt:now+1,body:'一起跨年'})
    insertCard(db,{...card,id:'expired',validTo:now,body:'一起过节'})
    assert.deepEqual(recentOwnerMoments(db,now),['共同余温：'+date,'最近聊过：'+work])
    assert.deepEqual(recentOwnerMoments(db,night+73*hour),['共同余温：一起跨年','最近聊过：'+date])
    assert.ok(recentOwnerMoments(db,now+73*hour).every(s=>!s.startsWith('共同余温')))
})

for(const qq of [false,true]) test('retrospection only changes dynamic tail on '+(qq?'QQ':'desktop'),t=>{
    const db=memory(t)
    if(qq) db.exec("insert into threads values('chat','s','qq','77',0)")
    const opts={...q(''),threadId:qq?'chat':'t',target:qq?'qq-reserved2' as const:'desktop' as const,asOf:now}
    const before=buildContext(db,{...opts,asOf:night-1,input:'早安'})
    insertCard(db,{scope:'s',kind:'event',id:'date',body:date,createdAt:night})
    for(const text of ['昨天太开心了','今天还在想昨天','昨晚真好','还想再约一次','昨天不开心','昨晚真好冷','牛奶纸盒折叠技巧','早安']){
        const input=qq?JSON.stringify([{msgId:'1',seq:1,text}]):text
        const ctx=buildContext(db,{...opts,input})
        assert.equal(ctx.view.prefixHash,before.view.prefixHash)
        assert.deepEqual(ctx.prefix,before.prefix)
        const expected=['昨天太开心了','今天还在想昨天','昨晚真好','还想再约一次'].includes(text)
        assert.equal(warmRetrospective(text),expected)
        assert.equal(ctx.tailNote.includes(date),expected)
    }
    assert.ok(!buildContext(db,{...opts,input:'昨天太开心了',asOf:night+73*hour}).tailNote.includes(date))
})
