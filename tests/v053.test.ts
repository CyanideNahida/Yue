import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {readdirSync,readFileSync,utimesSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {memory,temp,q} from './helpers.js'
import {setup,id} from './qq-harness.js'
import {one} from '../src/domain/types.js'
import {compact} from '../src/compression/compact.js'
import {autoCompactCooldownMs,runChatTurn} from '../src/core/chat.js'
import {DesktopService} from '../src/desktop/service.js'
import {MockProvider} from '../src/gateway/providers.js'
import {GatewayError} from '../src/gateway/client.js'

const valid=['{"facts":[]}','{"episode":"一起喝茶","handoff":"继续喝茶"}','{"facts":[],"additions":[]}']
async function history(t:TestContext){
    const db=memory(t),input={...q(''),target:'desktop' as const,provider:new MockProvider(),message:'喝茶',backupDir:temp(t),config:{keepRecentTurns:1}}
    await runChatTurn(db,input)
    await runChatTurn(db,input)
    return {db,input}
}

test('053 all three steps use 180s and disabled reasoning, accept fenced objects and discard failed snapshots',async t=>{
    const {db,input}=await history(t)
    for(const [step,code] of ['INVALID_EXTRACTION','INVALID_SUMMARY','INVALID_REVIEW'].entries()){
        for(const bad of ['{','null','[]','"text"','{} trailing']){
            const background=new MockProvider(r=>({content:'```json\n'+(r.step===step?bad:valid[r.step])+'\n```'}))
            await assert.rejects(compact(db,{...input,background}),{message:code})
            assert.deepEqual(readdirSync(input.backupDir),[])
            assert.equal(one(db,'select backup_ref from compression_jobs order by rowid desc limit 1').backup_ref,null)
        }
    }
    const background=new MockProvider(r=>({content:'  ```'+(r.step?'json':'')+'\r\n'+valid[r.step]+'\r\n```  '}))
    assert.ok((await compact(db,{...input,background})).changed)
    assert.deepEqual(background.calls.map(r=>[r.timeoutMs,r.reasoningEffort]),Array(3).fill([180000,'off']))
})

test('053 commit keeps newest five UUID snapshots and preserves manual files',async t=>{
    const {db,input}=await history(t),dir=input.backupDir
    const names=Array.from({length:7},()=>randomUUID()+'.db')
    const manual=['2026-12-24T10-05-00.db','other.db',randomUUID()+'.db.bak']
    for(const [i,name] of [...manual,...names].entries()){
        writeFileSync(join(dir,name),name)
        utimesSync(join(dir,name),100+i,100+i)
    }
    const result=await compact(db,input)
    assert.ok('jobId' in result)
    assert.deepEqual(readdirSync(dir).sort(),[...manual,...names.slice(-4),result.jobId+'.db'].sort())
    for(const name of manual) assert.equal(readFileSync(join(dir,name),'utf8'),name)
})

test('053 DesktopService streams background SSE, respects off, resets owner cooldown on settings change',async t=>{
    const {db,input}=await history(t)
    t.after(async()=>{server.close();server.closeAllConnections();await service.close()})
    const service=new DesktopService({dataDir:temp(t),smoke:true})
    const bodies:Record<string,unknown>[]=[]
    const server=createServer(async(req,res)=>{
        let data=''
        for await(const part of req) data+=part
        const step=bodies.length%3
        bodies.push(JSON.parse(data))
        res.writeHead(200,{'Content-Type':'text/event-stream'})
        res.write(': heartbeat\n\n')
        const finish=()=>{
            for(const content of [valid[step]!.slice(0,4),valid[step]!.slice(4)])
                res.write('data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n')
            res.end('data: [DONE]\n\n')
        }
        if(process.env.YUE_TEST_SLOW_SSE==='1'&&bodies.length===1){
            const timer=setInterval(()=>res.write(': heartbeat\n\n'),10000)
            const delay=setTimeout(finish,94000)
            res.on('close',()=>{clearInterval(timer);clearTimeout(delay)})
        }else finish()
    })
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const address=server.address()
    assert.ok(address&&typeof address==='object')
    const baseUrl='http://127.0.0.1:'+address.port
    await service.updateSettings({provider:'openai-compatible',baseUrl,model:'chat',utilityModel:'deepseek-v4.1-flash',reasoningEffort:'high'})
    const local=service['db']
    local.prepare("insert into kv values('owner','maintenance.failure.compression.t','{}',1,?)").run(Date.now())
    await service.updateSettings({softCompactTokens:60000})
    assert.equal(one(local,"select count(*) n from kv where key glob 'maintenance.failure.compression.*'").n,0)
    for(const effort of ['high','off'] as const){
        await service.updateSettings({reasoningEffort:effort})
        const {background}=service['models']()
        assert.ok((await compact(db,{...input,background})).changed)
        await runChatTurn(db,input)
    }
    assert.deepEqual(bodies.map(b=>b.reasoning_effort),['off','off','off','off','off','off'])
    assert.ok(bodies.every(b=>b.stream===true&&b.model==='deepseek-v4.1-flash'))
})

test('053 QQ timeout skips subsequent automatic retries until expiry, manual retry bypasses cooldown',async t=>{
    const {db}=setup(t)
    db.prepare("insert into threads values(?,'owner','qq',?,0)").run(id,id)
    const provider=new MockProvider(()=>({content:'',tool_calls:[{id:'c',type:'function',function:{name:'qq_send_message',arguments:'{}'}}]}))
    const background=new MockProvider(()=>{throw new GatewayError('TIMEOUT')})
    const input={principalId:'owner',threadId:id,target:'qq-reserved2' as const,asOf:Date.now(),provider,background,message:'你好',
        backupDir:temp(t),autoCompact:true,config:{keepRecentTurns:1,softThreshold:1},
        social:{tools:[],stop:()=>true,execute:async()=>({ok:true})}}
    const run=()=>runChatTurn(db,input)
    await run()
    assert.deepEqual((await run()).compression,{changed:false,error:'TIMEOUT'})
    const skipped=await run()
    assert.ok(skipped.compressionAdvice.soft)
    assert.equal(skipped.compression,undefined)
    assert.equal(background.calls.length,1)
    assert.equal(autoCompactCooldownMs,900000)
    db.prepare("update kv set updated_at=? where scope='owner' and key=?").run(Date.now()-autoCompactCooldownMs,'maintenance.failure.compression.'+id)
    assert.deepEqual((await run()).compression,{changed:false,error:'TIMEOUT'})
    assert.equal(background.calls.length,2)
    assert.ok((await compact(db,{...input,background:new MockProvider()})).changed)
})


