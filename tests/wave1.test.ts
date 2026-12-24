import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {temp,memory} from './helpers.js'
import {one,rows} from '../src/domain/types.js'
import {hash} from '../src/domain/identity.js'
import {migrate} from '../src/db/migrate.js'
import {syncAssets,literalPrefix} from '../src/import/assets.js'
import {buildContext} from '../src/context/builder.js'
import {MockProvider} from '../src/gateway/providers.js'
import {runChatTurn} from '../src/core/chat.js'
import {executeTool,search} from '../src/core/tools.js'
import {bootstrapHandoff,runDailyReflection} from '../src/reflection/daily.js'
import {rebuildSearchIndex} from '../src/memory/indexer.js'
import {requestTokens} from '../src/context/budget.js'
import {gapsFor,plan} from '../src/adapters/snowluma/protocol.js'

const qq={principalId:'owner',threadId:'qq:private:7',target:'qq-reserved2' as const,asOf:Date.now()}
function fixture(dir:string){
    const path=join(dir,'plugins/qq-agent-presets/presets')
    for(const p of [path,join(dir,'roles'),join(dir,'persona'),join(dir,'archive')]) mkdirSync(p,{recursive:true})
    const prefix='{{model}}\n\n'+[1,2,3,4,5].map(i=>'反例'+i+' → 正例'+i).join('\n')+'\n\n禁词：认、记、挡、守'
    const yaml='\uFEFF- insert:\r\n    - id: persona\r\n      config:\r\n        prefix: |-\r\n'+prefix.split('\n').map(l=>l?'          '+l:'').join('\r\n')+'\r\n\r\n    - id: other\r\n'
    const role='\uFEFF# [v1]\r\n\r\n# 回复示例（空格分条）\r\n你好 朋友\r\n\r\n'
    const canon=readFileSync('fixtures/synthetic/旧 桥/persona/canon.json','utf8')
    writeFileSync(join(dir,'persona/canon.json'),canon)
    writeFileSync(join(dir,'roles/玥.md'),role)
    writeFileSync(join(dir,'RULES.md'),'只读规则')
    writeFileSync(join(path,'qq-chat-v2.patch.yml'),yaml)
    writeFileSync(join(path,'qq-chat.patch.yml'),yaml.replace('{{model}}','独立一代'))
    return {prefix,role,canon,yaml}
}
const owner="insert into scopes values('owner','yue','owner','owner',0);insert into threads values('qq:private:7','owner','qq','qq:private:7',0);insert into threads values('desktop','owner','desktop',null,0)"
test('Wave1 BOM CRLF literal strip, immutable golden, old revision and append-only replay',async t=>{
    const dir=temp(t),db=memory(t),{prefix,role,canon,yaml}=fixture(dir)
    db.exec(owner)
    const provider=new MockProvider()
    await runChatTurn(db,{...qq,provider,message:'上轮原话'})
    const old=buildContext(db,qq)
    db.exec("update context_revisions set handoff_json='{}';drop table qq_predecessors;drop table asset_manifests;drop table verbatim_assets")
    migrate(db)
    const archive=join(dir,'archive/a.jsonl')
    const row=(n:number)=>JSON.stringify({key:'id'+n,conv:'private:7',msgId:String(n),ts:1000+n,from:'user',text:'旧话'+n})+'\n'
    writeFileSync(archive,row(1))
    const sync=()=>syncAssets(db,dir,qq.threadId,true)
    const first=await sync()
    assert.equal(first.added,5)
    assert.deepEqual(first.verification.missing,['wake'])
    writeFileSync(archive,row(1)+row(2))
    assert.equal((await sync()).changedFiles,1)
    assert.equal((await sync()).changedFiles,0)
    assert.equal(one(db,"select count(*) n from source_records where kind='archive'").n,2)
    assert.equal(hash(literalPrefix(yaml)),'b2757dfddf1f4c479d19d3c81681b22386a84b9286a3bf3e963f49f0378bf43c')
    assert.equal(literalPrefix(yaml),prefix)
    assert.deepEqual(Buffer.from(one(db,"select raw from verbatim_assets where kind='v2'").raw),Buffer.from(yaml))
    for(const name of ['memory_append','diary_write']) assert.throws(()=>executeTool(db,qq,name,{body:'禁用'}),/FORBIDDEN/)
    const c=buildContext(db,{...qq,model:'mock'})
    assert.equal(c.view.revision,old.view.revision+1)
    assert.notEqual(c.view.prefixHash,old.view.prefixHash)
    assert.equal(c.view.tokens,requestTokens(c.messages,c.tools,'mock'))
    assert.match(c.tailNote,/旧话1.*旧话2/s)
    const result=await runChatTurn(db,{...qq,provider,message:JSON.stringify([{msgId:'123456',seq:1,text:'你睡了吗玥'}])})
    assert.equal(result.revision,c.view.revision)
    const req=provider.calls.at(-1)!
    const systems=req.messages.filter(m=>m.role==='system')
    assert.equal(systems.length,1)
    const system=systems[0]!.content
    assert.doesNotMatch(system,/Yue-diary|\{\{model\}\}/)
    assert.equal(one(db,"select body from verbatim_assets where kind='canon'").body,canon)
    for(const original of [prefix.replace('{{model}}','mock'),role]){
        const start=system.indexOf(original)
        assert.ok(start>=0)
        assert.equal(hash(system.slice(start,start+original.length)),hash(original))
    }
    assert.doesNotMatch(system,/"parameters"|"function":/)
    const wake=req.messages.at(-1)!.content
    assert.match(wake,/^【当前角色】玥.*【反AI味】.*【禁词·零容忍.*【别管后台】.*【时间感】.*【引用：只在必要时用】.*\[seq=1\] 主人: 你睡了吗玥/s)
    assert.doesNotMatch(wake,/msgId|123456/)
    assert.match(JSON.stringify(req),/上轮原话/)
    assert.doesNotMatch(JSON.stringify(req),/独立一代|只读规则/)
    for(let i=0;i<10;i++) assert.equal(buildContext(db,{...qq,model:'mock',asOf:qq.asOf+i}).view.prefixHash,c.view.prefixHash)
    writeFileSync(join(dir,'roles/玥.md'),role+'\n')
    assert.equal((await sync()).added,1)
    assert.notEqual(buildContext(db,{...qq,model:'mock'}).view.prefixHash,c.view.prefixHash)
    const archiveId=one(db,'select archive from qq_predecessors').archive
    await assert.rejects(runChatTurn(db,{...qq,threadId:archiveId,provider,message:'禁止写'}),/READ_ONLY/)
})
test('Wave1 private diary sentinel absent in FTS, recall, tools, summary, transcript and usage',async t=>{
    const db=memory(t),provider=new MockProvider(),secret='sentinelwaveone'
    db.exec(owner)
    executeTool(db,{...qq,threadId:'desktop',diaryCheck:true},'diary_write',{body:secret,private:true})
    executeTool(db,qq,'diary_write',{text:'公开随笔',book:'owner'})
    executeTool(db,qq,'memory_append',{text:'长期内容'})
    assert.throws(()=>executeTool(db,qq,'diary_read',{book:'self'}))
    assert.throws(()=>executeTool(db,qq,'diary_write',{body:'禁止',private:true}))
    rebuildSearchIndex(db)
    if(db.searchMode==='fts5') assert.equal(rows(db,'select rowid from memory_fts where memory_fts match ?',secret).length,0)
    assert.deepEqual(search(db,qq,secret),[])
    assert.deepEqual(executeTool(db,qq,'diary_read',{}),['公开随笔'])
    assert.equal(executeTool(db,qq,'memory_read',{}),'长期内容')
    await runChatTurn(db,{...qq,provider,message:'今天怎么样'})
    await bootstrapHandoff(db,{...qq,provider})
    await runDailyReflection(db,{...qq,provider,force:true})
    for(const value of [provider.calls,buildContext(db,qq),...['messages','usage_ledger','search_docs','segments'].map(t=>rows(db,'select * from '+t))])
        assert.ok(!JSON.stringify(value).includes(secret))
})
test('Wave1 array ceiling, gap modes and unseen reply',()=>{
    assert.equal(plan('qq_send_message',{messages:Array(8).fill('好')},[],()=>[]).length,8)
    assert.throws(()=>plan('qq_send_message',{messages:Array(9).fill('好')},[],()=>[]))
    assert.throws(()=>plan('qq_send_message',{messages:'好',replyToMessageId:7},[],()=>[]))
    assert.deepEqual(gapsFor(['你好','嗯'],{gapMode:'length-based'}),[840])
    assert.deepEqual(gapsFor(['好','嗯'],{gapMode:'fixed',gapMs:500}),[500])
})
