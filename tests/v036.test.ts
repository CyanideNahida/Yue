import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {memory} from './helpers.js'
import {insertCard} from '../src/memory/repository.js'
import {indexLive} from '../src/memory/indexer.js'
import {bindEvidence} from '../src/memory/evidence.js'
import {addEpisode,executeTool,search} from '../src/core/tools.js'
import {buildContext} from '../src/context/builder.js'
import {shanghai,day} from '../src/domain/time.js'
import {action,recorder,type Round} from '../src/adapters/snowluma/live.js'
import type {Row} from '../src/domain/types.js'

const date='2026-12-20',at=shanghai(date),asOf=at+1000
const qq='qq:private:123',quote='店在槐花街十七号，进门向左。'
function setup(t:TestContext,threadId='desktop',fallback=false){
    const db=memory(t,fallback)
    db.exec(`insert into scopes values('owner','yue','owner','owner',0),('private','yue','private_diary','owner',0),('g','yue','group','group',0);
        insert into threads values('desktop','owner','desktop',null,0),('${qq}','owner','qq',null,0),
        ('private','private','desktop',null,0),('group','g','qq',null,0)`)
    const q={threadId,principalId:'owner',asOf}
    function msg(id:string,body:string,time=at,role='user',meta={},thread=threadId,scope='owner'){
        db.prepare(`insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at,metadata_json)
            values(?,?,?,?,?,?,?,?,?,?)`).run(id,scope,thread,thread===qq?'qq':'desktop',role,id,body,time,time,JSON.stringify(meta))
        indexLive(db,scope,'message',id)
    }
    function card(id:string,body:string,ref?:string,scope='owner',createdAt=at){
        insertCard(db,{id,body,scope,createdAt,kind:'fact'})
        indexLive(db,scope,'card',id)
        if(ref) bindEvidence(db,id,ref)
    }
    const run=(name:string,args:Row={})=>executeTool(db,q,'memory_'+name,args) as any
    const expand=(id:string,args:Row={})=>run('expand',{id,...args})
    return {db,q,msg,card,run,expand}
}

for(const fallback of [false,true]) test('036 recover exact detail and filter before ranking, fallback='+fallback,t=>{
    const {db,q,msg,card,run,expand}=setup(t,'desktop',fallback)
    msg('before','昨天的甜品店',at-1)
    msg('anchor','甜品店在哪里？')
    msg('detail',quote,at+1,'assistant')
    card('shop','甜品店约会','anchor')
    const ep=addEpisode(db,'owner','desktop','conversation','聊了甜品店',at+5,at,at+1)
    const find=(kind:string)=>run('search',{text:'甜品店',kind,fromDate:date,toDate:date})
    const hit=find('card')[0]
    assert.equal(hit.evidenceCount,1)
    assert.equal(hit.occurredAt,date+' 00:00')
    assert.equal(hit.relativeTime,'今天')
    assert.equal(hit.body,hit.excerpt)
    assert.equal(hit.expandId,'shop')
    assert.equal(find('episode')[0].expandId,ep)
    assert.deepEqual(find('message').map((r:Row)=>r.id),['anchor'])
    assert.ok(search(db,q,'甜品店').some(x=>x.body==='甜品店约会'))
    for(const id of [hit.expandId,ep,'anchor']) assert.ok(expand(id).messages.some((m:Row)=>m.text===quote))
    const days=run('timeline',{fromDate:'2026-12-19',toDate:date})
    assert.deepEqual(days.map((d:Row)=>[d.date,d.messageCount]),[[date,2],['2026-12-19',1]])
    assert.equal(days[0].cards[0].id,'shop')
    assert.equal(days[0].sampleExpandId,ep)
    assert.equal(days[1].preview,'昨天的甜品店')
    assert.equal(expand(days[1].sampleExpandId).messages[0].text,'昨天的甜品店')
})
test('036 QQ speech receipts, nearest message and readable batches',t=>{
    const {db,msg,card,expand,run}=setup(t,qq)
    msg('batch',JSON.stringify([{msgId:'1',text:'先说一句'},{msgId:'2',text:quote}]))
    db.prepare("insert into qq_incoming values(?,'3','还有一件事',?)").run(qq,at+1)
    db.prepare(`insert into deliveries(delivery_id,scope,thread_id,turn_id,channel,action,part_no,payload_json,payload_hash,state,created_at,updated_at,confirmed_at)
        values('sent','owner',?,'t','qq','message',0,'{"text":"门口见"}','x','confirmed',?,?,?)`).run(qq,at,at+2,at+2)
    card('in','收件回执','in:'+JSON.stringify([qq,'3']))
    card('out','发件回执','out:sent')
    for(const [id,text] of [['in','还有一件事'],['out','门口见']] as const){
        const r=expand(id)
        assert.equal(r.anchorSeq,1)
        assert.equal(r.messages[0].text,'先说一句\n'+quote)
        assert.equal(r.messages[1].text,text)
    }
    assert.equal(run('search',{text:'收件回执',kind:'card'})[0].evidenceCount,1)
})
test('036 rollup and episode pagination under serialized budget',t=>{
    const {db,msg,expand,run,card}=setup(t)
    for(let i=0;i<39;i++) msg('m'+i,'长'.repeat(900),at+i)
    db.prepare("insert into episode_rollups values('roll','owner','desktop',2,?,?,'回顾',1,2,'rev',?,'active')").run(at,asOf,asOf)
    assert.equal(run('timeline')[0].sampleExpandId,'roll')
    assert.equal(expand('roll',{radius:1}).nextOffset,3)
    const ep=addEpisode(db,'owner','desktop','conversation','长对话',asOf,at,asOf)
    let offset=0
    while(offset<39){
        const page=expand(ep,{offset,radius:15})
        assert.ok(JSON.stringify(page).length<=6000&&page.messages.length>0)
        for(const m of page.messages){assert.equal(m.id,'m'+offset++);assert.ok(m.text.length<=500)}
        assert.equal(page.hasMore,offset<39)
        if(page.hasMore) assert.equal(page.nextOffset,offset)
    }
    const middle=expand('m20',{radius:15})
    assert.ok(JSON.stringify(middle).length<=6000&&middle.messages.some((m:Row)=>m.id==='m20'))
    card('orphan','原'.repeat(900))
    assert.equal(expand('orphan').source.body.length,900)
    assert.deepEqual(expand('orphan').messages,[])
})
test('036 fail closed across scopes, threads, roles, time and private diaries',t=>{
    const {db,msg,card,expand,run}=setup(t)
    msg('visible','密码：unexpectedSecret')
    const secret='禁止泄漏'
    msg('future',secret,asOf+1)
    msg('failed',secret,at,'assistant',{failed:true})
    msg('tools',secret,at,'assistant',{tool_calls:[]})
    msg('tool',secret,at,'tool')
    msg('other',secret,at,'user',{},qq)
    msg('hidden',secret,at,'user',{},'private','private')
    msg('foreign',secret,at,'user',{},'group','g')
    card('hiddenCard',secret,undefined,'private')
    card('later',secret,undefined,'owner',asOf+1)
    const ids=[addEpisode(db,'owner',null,'private_diary',secret,at),addEpisode(db,'private',null,'private_diary',secret,at),
        addEpisode(db,'owner',qq,'conversation',secret,at),addEpisode(db,'owner',null,'conversation',secret,asOf+1)]
    for(const id of [...ids,'unknown','future','failed','tools','tool','other','hidden','hiddenCard','foreign','later'])
        assert.deepEqual(expand(id),{found:false,messages:[]})
    assert.deepEqual(run('search',{text:secret}),[])
    assert.equal(run('timeline')[0].messageCount,1)
    assert.doesNotMatch(JSON.stringify([expand('visible'),run('timeline')]),/禁止泄漏|unexpectedSecret/)
})
test('036 owner, diary and strict arguments',t=>{
    const {db,q,run,expand}=setup(t)
    for(const name of ['memory_expand','memory_timeline']){
        for(const access of [{...q,diaryCheck:true},{...q,threadId:'group',principalId:'group'},{...q,principalId:'other'}])
            assert.throws(()=>executeTool(db,access,name,name==='memory_expand'?{id:'x'}:{}),/ACCESS_DENIED/)
    }
    for(const args of [{radius:0},{radius:99},{radius:1.5},{radius:'6'},{offset:-1},{sql:'select 1'}])
        assert.throws(()=>expand('x',args),/INVALID_TOOL/)
    for(const args of [{fromDate:'2026-99-99'},{toDate:'2026-02-29'},{fromDate:date,toDate:'2026-12-19'}]){
        assert.throws(()=>run('timeline',args),/INVALID_TOOL/)
        assert.throws(()=>run('search',{text:'查',...args}),/INVALID_TOOL/)
    }
    assert.throws(()=>run('timeline',{fromDate:'2026-01-01'}))
    assert.throws(()=>run('search',{text:'查',kind:'private_diary'}))
})
test('036 frozen prefix and redacted live labels',t=>{
    const {db,q,run,msg}=setup(t,qq)
    msg('m','测试',at-day)
    const ctx=(i:number)=>buildContext(db,{...q,asOf:asOf+i,input:'提问'+i,target:'qq-reserved2',wake:{reason:'message'}})
    const first=ctx(0)
    assert.match(first.tailNote,/memory_expand/)
    let i=0
    for(const name of ['search','expand','timeline']){
        run(name,name==='search'?{text:'测试'}:name==='expand'?{id:'m'}:{})
        const next=ctx(++i)
        assert.equal(next.view.prefixHash,first.view.prefixHash)
        assert.deepEqual(next.prefix,first.prefix)
        assert.match(JSON.stringify(next.tools),new RegExp('memory_'+name))
    }
    assert.equal(action('memory_expand'),'翻看原话')
    assert.equal(action('memory_timeline'),'按日期翻目录')
    const round:Round={start:at,reason:'test',steps:[]}
    recorder(round,['sensitiveValue'])('',[{name:'memory_expand',arguments:'{"id":"sensitiveValue","radius":6}'}])
    assert.match(round.steps[0]!.body,/radius/)
    assert.doesNotMatch(round.steps[0]!.body,/sensitiveValue/)
})
