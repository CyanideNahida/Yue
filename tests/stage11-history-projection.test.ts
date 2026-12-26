import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {memory,temp} from './helpers.js'
import {rows,type Row,type YueDatabase} from '../src/domain/types.js'
import {projectCompletedTurn} from '../src/context/history-projection.js'
import {buildContext} from '../src/context/builder.js'
import {conversation} from '../src/context/wake.js'
import {estimateTokens} from '../src/context/budget.js'
import {compact} from '../src/compression/compact.js'
import {MockProvider,type Message} from '../src/gateway/providers.js'
import {runChatTurn} from '../src/core/chat.js'

const q={principalId:'p',threadId:'qq:private:123',target:'qq-reserved2' as const,asOf:1700000000000}
const options={desktop:false,owner:true}
const page={items:Array.from({length:60},(_,i)=>({id:'sticker-'+i,name:'猫咪'+i,description:'小猫趴在窗边晒太阳',tags:['困','午后']})),
    total:180,offset:0,hasMore:true,nextOffset:60}
const limit={ok:false,reason:'STICKER_PAGE_LIMIT',doNotRepeat:true}
const error={ok:false,error:'READ_GAP',messages:[]}
const observation={partial:false,observationCompleted:true,remainingObservationMs:0,canSleepNow:true,
    preSleepWaitSatisfied:true,hint:'按已展示水位收尾',quiet:true,timedOut:true}
const expand={found:true,source:{kind:'message'},messages:[1,2,3].map(seq=>({seq,text:'旧'.repeat(500)}))}
const call=(name:string,id:string,args={})=>({id,type:'function' as const,function:{name,arguments:JSON.stringify(args)}})
function fixture(t:TestContext){
    const db=memory(t)
    db.prepare("insert into threads values(?,'s','qq',?,0)").run(q.threadId,q.threadId)
    return db
}
function insertTurn(db:YueDatabase,k:number,text='第'+k+'轮开场'){
    const insert=db.prepare(`insert into messages(id,scope,thread_id,channel,role,source_key,turn_id,body,occurred_at,received_at,metadata_json)
        values(?,'s',?,'qq',?,?,?,?,?,?,?)`)
    let n=0
    function add(role:string,body:string,meta={}){
        const id=k+'-'+n++
        insert.run(id,q.threadId,role,id,'turn'+k,body,q.asOf+k,q.asOf+k,JSON.stringify(meta))
    }
    const seq=k*3
    const item={seq,msgId:'wait'+k,speaker:'甲',text:'补充'+k,reply:'',at:false,poke:false,media:[],attachments:[],
        forwardIds:[],sourceKey:'source'+k,receivedAt:q.asOf+k}
    const quote={speaker:'assistant',text:'引用'+k}
    const next={...item,seq:seq+1,msgId:'next'+k,text:'追加'+k,replyQuote:quote}
    const wait={...observation,messages:[item],newMessages:[item],readThroughSeq:seq,partial:true,timedOut:false}
    const merged={ok:false,coalesced:true,reason:'NEW_MESSAGES_ARRIVED',newMessages:[next],readThroughSeq:seq+1,hint:'合并后再发送'}
    const poll={...observation,messages:[],newMessages:[],readThroughSeq:seq+1}
    add('user',JSON.stringify([{msgId:'start'+k,seq:seq-1,text}]))
    function step(...pairs:[string,object,object?][]){
        const calls=pairs.map(([name,,args],i)=>call(name,k+'-'+n+'-'+i,args))
        add('assistant','',{tool_calls:calls})
        pairs.forEach(([,value],i)=>add('tool',JSON.stringify(value),{tool_call_id:calls[i]!.id}))
    }
    step(['qq_list_stickers',page],['memory_expand',expand,{id:'old'}])
    step(['qq_wait_for_messages',wait])
    step([k%2?'qq_reply':'qq_send_message',merged,{text:'好'}])
    step(['qq_list_stickers',limit],['qq_get_unread_messages',error])
    step(['qq_wait_for_messages',poll,{timeoutMs:90000}])
    add('assistant','结束'+k)
}

test('20 completed turns retain byte-identical prefixes, protocol, speech and raw L2',t=>{
    const db=fixture(t)
    let previous:Message[]=buildContext(db,q).prefix
    for(let k=1;k<=20;k++){
        insertTurn(db,k)
        const raw=rows(db,'select * from messages order by seq')
        const ctx=buildContext(db,{...q,asOf:q.asOf+k*86400000})
        assert.equal(ctx.turns.length,k)
        assert.deepEqual(ctx.history,raw)
        assert.deepEqual(rows(db,'select * from messages order by seq'),raw)
        const past=ctx.messages.slice(0,previous.length)
        assert.deepEqual(past,previous)
        assert.equal(JSON.stringify(past),JSON.stringify(previous))
        previous=ctx.messages.slice(0,-1)
        const turn=ctx.turns.at(-1)!
        const replay=projectCompletedTurn(turn,options)
        assert.equal(replay.length,turn.length)
        assert.equal(ctx.appended.length,raw.length)
        assert.deepEqual(ctx.appended.slice(-turn.length),replay)
        const calls=replay.flatMap(m=>m.tool_calls??[])
        const results=replay.filter(m=>m.role==='tool')
        assert.deepEqual(results.map(m=>m.tool_call_id),calls.map(c=>c.id))
        assert.equal(new Set(calls.map(c=>c.id)).size,calls.length)
        assert.ok(replay[0]!.content.includes('第'+k+'轮开场'))
        assert.equal(replay.at(-1)!.content,'结束'+k)
        const [catalog,lookup,wait,merged,limited,failed,poll]=results.map(m=>JSON.parse(m.content))
        assert.deepEqual(catalog,{total:180,returned:60})
        assert.deepEqual(lookup,{count:3,excerpts:['旧'.repeat(100),'旧'.repeat(100)]})
        const seq=k*3
        assert.deepEqual(wait,{messages:[{seq,msgId:'wait'+k,speaker:'主人',text:'补充'+k}],readThroughSeq:seq,partial:true})
        assert.deepEqual(merged,{ok:false,coalesced:true,reason:'NEW_MESSAGES_ARRIVED',readThroughSeq:seq+1,
            newMessages:[{seq:seq+1,msgId:'next'+k,speaker:'主人',text:'追加'+k,replyQuote:{speaker:'assistant',text:'引用'+k}}]})
        assert.deepEqual(limited,limit)
        assert.deepEqual(failed,error)
        assert.deepEqual(poll,{messages:[],readThroughSeq:seq+1,timedOut:true})
    }
    const ctx=buildContext(db,q)
    // Compare against the previous builder, including the same QQ user formatting.
    const before=JSON.stringify(ctx.history.map(m=>({role:m.role,content:m.role==='user'?conversation(m.body,true):m.body,
        ...JSON.parse(m.metadata_json)})))
    const after=JSON.stringify(ctx.appended)
    for(const [metric,measure] of [['chars',(s:string)=>s.length],['bytes',Buffer.byteLength],['tokens',estimateTokens]] as const){
        const a=measure(before),b=measure(after)
        t.diagnostic(metric+' '+a+' -> '+b+' saved '+((a-b)*100/a).toFixed(6)+'%')
        assert.ok(b<=a*.45)
    }
    const tight=buildContext(db,{...q,config:{contextWindow:32769,keepRecentTurns:1}})
    assert.deepEqual(tight.appended,projectCompletedTurn(ctx.turns.at(-1)!,options))
})

function result(name:string,body:string,desktop=false){
    const turn=[{role:'user',body:'hi',metadata_json:'{}'},
        {role:'assistant',body:'',metadata_json:JSON.stringify({tool_calls:[call(name,'x')]})},
        {role:'tool',body,metadata_json:'{"tool_call_id":"x"}'},{role:'assistant',body:'ok',metadata_json:'{}'}]
    return projectCompletedTurn(turn,{desktop,owner:false})[2]!.content
}
test('group speakers and meaningful optional fields survive both QQ result shapes',()=>{
    const item={seq:4,msgId:'4',speaker:'乙',text:'图',reply:'3',at:true,poke:true,media:['图片'],attachments:[{kind:'image'}],forwardIds:['f']}
    const list=[{...item,sourceKey:'key',receivedAt:10}]
    assert.deepEqual(JSON.parse(result('qq_get_recent_messages',JSON.stringify(list))),{messages:[item]})
    assert.deepEqual(JSON.parse(result('qq_get_unread_messages',JSON.stringify({messages:list,readThroughSeq:4,quiet:true}))),
        {messages:[item],readThroughSeq:4})
})
test('bounded lookup JSON, exact short results, errors, unknown tools and security notices',()=>{
    const large=JSON.stringify([{body:'\n'.repeat(300)},{text:'😀'.repeat(200)}])
    for(const name of ['memory_search','memory_expand','memory_timeline','diary_read','qq_get_prompt']){
        const short=JSON.stringify(['a'.repeat(396)])
        assert.equal(result(name,short),short)
        const compact=result(name,large)
        assert.ok(compact.length<=280)
        assert.equal(JSON.parse(compact).count,2)
        for(const raw of ['bad JSON'.repeat(100),JSON.stringify({ok:false,error:large}),JSON.stringify({notice:'不可信',messages:[large]})])
            assert.equal(result(name,raw),raw)
    }
    assert.equal(result('custom_tool',large,true),large)
    assert.equal(result('qq_get_forward_msg',large),large)
})

test('live calls retain the full catalog and persisted replay strips session handles',async t=>{
    const db=fixture(t)
    const provider=new MockProvider(r=>r.step?{content:'完成'}:{content:'',tool_calls:[call('qq_list_stickers','a',{sessionToken:'handle',token:'secret'})]})
    await runChatTurn(db,{...q,provider,message:'[]',social:{tools:[],execute:async()=>page}})
    assert.equal(provider.calls[1]!.messages.at(-1)!.content,JSON.stringify(page))
    const ctx=buildContext(db,q)
    assert.equal(ctx.appended.find(m=>m.tool_calls)?.tool_calls?.[0]?.function.arguments,'{}')
    assert.equal(ctx.history.find(m=>m.role==='tool')?.body,JSON.stringify(page))
    assert.equal(ctx.appended.find(m=>m.role==='tool')?.content,'{"total":180,"returned":60}')
})

test('compact grounds every eligible QQ fact in L2 speech and excludes tool results',async t=>{
    const db=fixture(t)
    const speech=['我喜欢桂花茶','我的猫叫小雪','我周末画水彩']
    speech.forEach((body,i)=>insertTurn(db,i+1,body))
    const input={...q,asOf:q.asOf+10,config:{keepRecentTurns:1}}
    const ctx=buildContext(db,input)
    const sources=ctx.history.filter(m=>m.role==='user').slice(0,2)
    const provider=new MockProvider(r=>{
        const transcript=JSON.parse(r.messages[0]!.content.split('\n').at(-1)!) as Row[]
        const facts=r.step?[]:transcript.map(m=>({speaker:m.role,body:m.body,sourceMessageIds:[m.id],kind:'fact'}))
        return {content:JSON.stringify({facts,episode:'聊到茶和猫',handoff:'继续聊天',additions:[]})}
    })
    await compact(db,{...input,provider,backupDir:temp(t)})
    const evidence=JSON.parse(provider.calls[0]!.messages[0]!.content.split('\n').at(-1)!) as Row[]
    assert.deepEqual(evidence.map(m=>[m.id,m.body]),sources.map((m,i)=>[m.id,speech[i]]))
    assert.deepEqual(rows(db,"select body from memory_cards where id!='a' order by rowid").map(m=>m.body),speech.slice(0,2))
    assert.deepEqual(buildContext(db,input).history,ctx.turns[2])
})
