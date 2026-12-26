import {test} from 'node:test'
import assert from 'node:assert/strict'
import {memory} from './helpers.js'
import {one,rows} from '../src/domain/types.js'
import {insertCard} from '../src/memory/repository.js'
import {refreshCardDocument,removeSearchDocument} from '../src/memory/search-projection.js'
import {cosineSimilarity,createHttpEmbedder,dequantizeInt8,quantizeInt8,recallHybrid,type Embedder} from '../src/memory/embedder.js'
import {buildContext} from '../src/context/builder.js'
import {crossThreadPulse} from '../src/context/cross-thread.js'

test('stage12 Int8 vector quantization preserves cosine similarity and handles zero/invalid vectors',()=>{
    const raw=Float32Array.from({length:64},(_,i)=>Math.sin(i*0.37)*1.75-Math.cos(i*0.19)*0.8)
    const {scale,bytes}=quantizeInt8(raw)
    assert.equal(bytes.length,64)
    assert.ok(scale>0)
    const restored=dequantizeInt8(bytes,scale)
    assert.ok(cosineSimilarity(raw,restored)>0.999)

    const zero=new Float32Array(16)
    const zq=quantizeInt8(zero)
    assert.equal(zq.scale,0)
    assert.deepEqual([...dequantizeInt8(zq.bytes,zq.scale)],Array(16).fill(0))
    assert.throws(()=>quantizeInt8(Float32Array.from([1,NaN])),/INVALID_EMBEDDINGS/)
})

test('stage12 recallHybrid caches Int8 vectors in SQLite, re-embeds only deltas, and cleans up on removal',async t=>{
    const db=memory(t)
    insertCard(db,{id:'milk',scope:'s',kind:'preference',body:'我喝牛奶容易肚子不舒服',createdAt:5})
    insertCard(db,{id:'tea',scope:'s',kind:'preference',body:'平时下午爱喝热乌龙茶',createdAt:6})
    refreshCardDocument(db,'s','milk',6)
    refreshCardDocument(db,'s','tea',6)
    db.exec("insert into scopes values('priv','yue','private_diary','p',0);insert into episodes(id,scope,thread_id,kind,body,started_at,created_at,content_hash,committed_at) values('pd1','priv',null,'private_diary','绝密自留本内容',7,7,'h',7)")

    const calls:string[][]=[]
    const vecFor=(text:string)=>text.includes('牛奶')||text.includes('拿铁')||text.includes('乳制品')
        ?Float32Array.from([0.92,0.31,0.12,-0.18])
        :text.includes('乌龙')?Float32Array.from([-0.25,0.88,0.22,0.15])
        :Float32Array.from([0.1,0.1,0.95,0.05])
    const embedder:Embedder={
        id:'mock-v1',
        dimensions:4,
        async embed(texts){
            calls.push([...texts])
            return texts.map(vecFor)
        }
    }

    const q={principalId:'p',threadId:'t',asOf:20,limit:3,text:'帮我看看能不能点热乳制品饮品',mode:'current' as const}
    const r1=await recallHybrid(db,q,{embedder,minSimilarity:0.75,persistVectors:true})
    assert.ok(r1.selected.some(h=>h.id==='milk'))
    assert.equal(calls.length,1)
    assert.equal(calls[0]!.length,4) // 1 query + 3 eligible cards ('a', 'milk', 'tea')
    assert.equal(one(db,'select count(*) n from memory_vectors').n,3)
    assert.equal(one(db,"select count(*) n from memory_vectors where scope='priv' or target_id='pd1'").n,0)

    // Read-only warm lookup embeds ONLY the query (1 text instead of 4!) and performs 0 writes
    db.exec('pragma query_only=on')
    const r2=await recallHybrid(db,q,{embedder,minSimilarity:0.75})
    db.exec('pragma query_only=off')
    assert.ok(r2.selected.some(h=>h.id==='milk'))
    assert.equal(calls.length,2)
    assert.equal(calls[1]!.length,1)

    // Modifying one card re-embeds only the query + that 1 changed card
    db.prepare("update memory_cards set body='平时下午只喝热桂花乌龙茶' where id='tea'").run()
    refreshCardDocument(db,'s','tea',25)
    await recallHybrid(db,{...q,asOf:30},{embedder,minSimilarity:0.75,persistVectors:true})
    assert.equal(calls.length,3)
    assert.equal(calls[2]!.length,2)

    // Removing a search document also purges its cached vector
    removeSearchDocument(db,'s','card','tea')
    assert.equal(one(db,"select count(*) n from memory_vectors where target_id='tea'").n,0)
    assert.throws(()=>db.exec("insert into memory_vectors values('private_diary','card','x','m',4,'h',1,x'00000000',1)"))
})

test('stage12 createHttpEmbedder validates URLs, reorders out-of-order indices, and guards errors',async()=>{
    assert.throws(()=>createHttpEmbedder({baseUrl:'http://remote.example.com/v1',model:'emb'}),/EMBEDDER_HTTP_ERROR/)
    assert.throws(()=>createHttpEmbedder({baseUrl:'https://user:pw@api.example.com/v1',model:'emb'}),/EMBEDDER_HTTP_ERROR/)

    let seenBody=''
    const emb=createHttpEmbedder({
        baseUrl:'http://127.0.0.1:11434/v1/',
        apiKey:'test-key',
        model:'bge-small',
        dimensions:3,
        fetchImpl:async(input,init)=>{
            assert.equal(String(input),'http://127.0.0.1:11434/v1/embeddings')
            seenBody=String(init?.body)
            return Response.json({
                data:[
                    {index:1,embedding:[0,1,0]},
                    {index:0,embedding:[1,0,0]}
                ]
            })
        }
    })
    const out=await emb.embed(['第一句','第二句'])
    assert.match(seenBody,/"dimensions":3/)
    assert.deepEqual([...out[0]!],[1,0,0])
    assert.deepEqual([...out[1]!],[0,1,0])

    const broken=createHttpEmbedder({
        baseUrl:'https://api.example.com/v1',
        model:'bge-small',
        dimensions:3,
        fetchImpl:async()=>Response.json({data:[{index:0,embedding:[1,2]}]})
    })
    await assert.rejects(()=>broken.embed(['测试']),/INVALID_EMBEDDINGS/)
})

test('stage12 One-Brain crossThreadPulse syncs Desktop and QQ dynamic tails without prefix drift or leaks',t=>{
    const db=memory(t)
    const baseAt=Date.parse('2026-12-26T15:00:00+08:00')
    db.exec(`
        insert into scopes values('owner','yue','owner','owner',0);
        insert into scopes values('grp','yue','group','grp',0);
        insert into scopes values('priv','yue','private_diary','owner',0);
        insert into threads values('desktop','owner','desktop','desktop',0);
        insert into threads values('qq:private:10001','owner','qq','qq:private:10001',0);
        insert into threads values('qq:group:999','grp','qq','qq:group:999',0);
    `)

    const desk0=buildContext(db,{principalId:'owner',threadId:'desktop',target:'desktop',asOf:baseAt,model:'mock',input:'你好'})
    const qq0=buildContext(db,{principalId:'owner',threadId:'qq:private:10001',target:'qq-reserved2',asOf:baseAt,model:'mock',input:'[]'})

    // Activity happens on QQ private thread + group thread + private_diary
    db.prepare('insert into qq_incoming values(?,?,?,?)').run('qq:private:10001','msg:1','我刚下班到家啦',baseAt+60_000)
    db.prepare(`insert into deliveries(delivery_id,scope,thread_id,turn_id,channel,action,part_no,payload_json,payload_hash,state,attempt_count,created_at,updated_at,confirmed_at)
        values('d1','owner','qq:private:10001','t1','qq','message',0,?,'h1','confirmed',1,?,?,?)`)
        .run(JSON.stringify({text:'快去歇会儿，今天辛苦啦'}),baseAt+65_000,baseAt+65_000,baseAt+65_000)
    db.prepare('insert into qq_incoming values(?,?,?,?)').run('qq:group:999','msg:2','群聊绝不能串进私聊近况',baseAt+70_000)
    db.prepare("insert into episodes(id,scope,thread_id,kind,body,started_at,created_at,content_hash,committed_at) values('pd2','priv',null,'private_diary','私密日记绝不外泄',?,?, 'h2',?)")
        .run(baseAt+75_000,baseAt+75_000,baseAt+75_000)

    // Opening Desktop sees the QQ interaction in dynamic tail ONLY, with 0 prefix drift!
    const desk1=buildContext(db,{principalId:'owner',threadId:'desktop',target:'desktop',asOf:baseAt+120_000,model:'mock',input:'切到电脑跟你说句话'})
    assert.equal(desk1.view.prefixHash,desk0.view.prefixHash)
    assert.deepEqual(desk1.prefix,desk0.prefix)
    assert.match(desk1.tailNote,/另一端近况.*QQ私聊.*我刚下班到家啦.*快去歇会儿/)
    assert.doesNotMatch(desk1.tailNote,/群聊绝不能串|私密日记绝不外泄/)

    // Now Desktop has a newer turn -> QQ dynamic tail sees Desktop pulse, Desktop no longer repeats older QQ pulse!
    db.prepare(`insert into messages(id,scope,thread_id,channel,role,source_key,turn_id,body,media_json,occurred_at,received_at,metadata_json)
        values('m1','owner','desktop','desktop','user','sk1','dt1','我在电脑前改代码呢','[]',?,?,'{}'),
              ('m2','owner','desktop','desktop','assistant','sk2','dt1','那我陪你坐着，别熬太晚','[]',?,?,'{}')`)
        .run(baseAt+180_000,baseAt+180_000,baseAt+185_000,baseAt+185_000)

    assert.deepEqual(crossThreadPulse(db,{scope:'owner',threadId:'desktop',asOf:baseAt+200_000}),[])
    const qq1=buildContext(db,{principalId:'owner',threadId:'qq:private:10001',target:'qq-reserved2',asOf:baseAt+200_000,model:'mock',input:'[{"msgId":"9","seq":1,"speaker":"10001","text":"看手机啦"}]'})
    assert.equal(qq1.view.prefixHash,qq0.view.prefixHash)
    assert.deepEqual(qq1.prefix,qq0.prefix)
    assert.match(qq1.tailNote,/【另一端近况】[\s\S]*桌面.*我在电脑前改代码呢[\s\S]*那我陪你坐着/)
    assert.equal(rows(db,'select * from memory_cards').length>=0,true)
})
