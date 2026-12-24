import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {existsSync,mkdirSync,readFileSync,symlinkSync,utimesSync,writeFileSync} from 'node:fs'
import {memory,temp} from './helpers.js'
import {openDatabase} from '../src/db/open.js'
import {indexLive} from '../src/memory/indexer.js'
import {DesktopService} from '../src/desktop/service.js'
import {readConfig,saveConfig,patchConfig,type SecretCodec} from '../src/desktop/config.js'
import {cleanupStaleUpdates} from '../src/desktop/updater.js'
import {ipcCode,ipcMessage} from '../src/desktop/errors.js'
import {parseSSE,reasoningLimit} from '../src/gateway/client.js'
import {MockProvider} from '../src/gateway/providers.js'
import {claimDiary,catchUpDiary} from '../src/reflection/maintenance.js'
import {shanghai} from '../src/domain/time.js'
import {feedback,validateSession} from '../src/adapters/snowluma/protocol.js'
import {computeBurstGaps,permittedTools,Reserved2} from '../src/adapters/snowluma/reserved2.js'
import {stickerPage} from '../src/media/stickers.js'

test('IPC shutdown stays silent and codes never expose arbitrary error details',()=>{
    assert.equal(ipcMessage(new Error("Error invoking remote method 'yue:monitor': Error: CLOSING")),undefined)
    assert.equal(ipcCode(Error('CONTEXT_OVERFLOW_1234')),'CONTEXT_OVERFLOW')
    for(const code of ['DENIED','ACCESS_DENIED','RETRY_DENIED','WRITER_BUSY','PRIVATE_LOCKED','INVALID_IMAGE','CONTEXT_OVERFLOW']){
        assert.equal(ipcCode(Error(code)),code)
        assert.match(ipcMessage(Error(code))!,/\p{Script=Han}/u)
        assert.ok(!ipcMessage(Error(code))!.includes(code))
    }
    for(const raw of ['UNKNOWN_SECRET','DENIED C:/secret','AUTH\nstack','sk-secret'])
        assert.equal(ipcCode(Error(raw)),'OPERATION_FAILED')
})
test('QQ tools require this turn’s session token, preserve warnings and increase typing time',()=>{
    for(const tool of permittedTools(true)){
        const {name,parameters}=tool.function
        if(!name.startsWith('qq_')) continue
        assert.ok(parameters.required.includes('sessionToken'))
        assert.throws(()=>validateSession(name,{token:'live'},'live'),/V2-04/)
        assert.throws(()=>validateSession(name,{sessionToken:'old'},'live'),/V2-04/)
        validateSession(name,{sessionToken:'live'},'live')
    }
    const f=feedback(['一 二','三','四'])
    assert.ok(f.warn&&f.hint)
    assert.equal(f.hint,f.burstHint)
    assert.equal(f.warn,f.spaceWarning)
    const times=computeBurstGaps(['嗯','好'.repeat(30),'好'.repeat(200),'完'],()=>.5)
    assert.ok(times[0]!<2500&&times[0]!<times[1]!&&times[1]!<times[2]!)
    assert.equal(times[2],10000)
})
test('legacy sticker counts add to confirmed rounds until the next confirmed sticker',t=>{
    const db=memory(t),id='qq:private:7'
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('qq:private:7','owner','qq','qq:private:7',0)")
    db.prepare("insert into kv values('owner',?,?,1,0)").run('legacy.social.'+id,JSON.stringify({roundsSinceSticker:3}))
    let now=Date.now()
    const state=new Reserved2(db,20000,()=>now)
    const debt=()=>state.stickerDebt(id,'开心',true)
    assert.equal(debt(),'')
    const add=(action:string)=>db.prepare("insert into deliveries(delivery_id,scope,thread_id,channel,turn_id,part_no,action,payload_json,payload_hash,state,created_at,updated_at,confirmed_at) values(?,'owner',?,'qq',?,0,?,'{}','hash','confirmed',?,?,?)").run(action,id,action,action,now,now,now)
    add('message')
    assert.match(debt(),/表情/)
    now+=1300000
    add('sticker')
    assert.equal(debt(),'')
})
test('sticker pages rotate unused ties and expose the entire pack without paths',()=>{
    const list=['meme','nk','self'].flatMap(source=>Array.from({length:51},(_,i)=>({
        source,id:source+i,original:source+'/'+i,description:'笑',path:'private',lastUsed:i===50?1:null
    })))
    const page=(cursor:number,seed=1)=>stickerPage(list,'笑',{cursor},seed)
    const first=page(0),ids=first.items.slice(0,8).map(s=>s.id)
    assert.equal(ids.filter(id=>id.startsWith('meme')).length,3)
    assert.equal(ids.filter(id=>id.startsWith('self')).length,1)
    assert.notEqual(page(0,2).items[0]?.id,ids[0])
    const next=page(first.nextOffset!),last=page(next.nextOffset!)
    assert.equal(last.hasMore,false)
    assert.equal(first.total,153)
    assert.equal(new Set([...first.items,...next.items,...last.items].map(s=>s.id)).size,153)
    assert.doesNotMatch(JSON.stringify(first),/private|50"/)
})
test('SSE reasoning stops at a clean boundary without losing the answer',async()=>{
    const delta={reasoning_content:'玥'.repeat(reasoningLimit-1)+'🌙'.repeat(50000),content:'完成'}
    const reply=await parseSSE(new Response('data: '+JSON.stringify({choices:[{delta}]})+'\n\ndata: [DONE]\n\n'))
    assert.ok(reply.reasoning_content!.length<reasoningLimit+20)
    assert.match(reply.reasoning_content!,/已截断/)
    assert.equal(reply.content,'完成')
})
test('updater cleans only stale staging directories with expected files',async t=>{
    const dir=temp(t)
    for(const name of ['Yue-update-123456','yue-update-abcdef','Yue-update-654321','other']){
        const path=join(dir,name)
        mkdirSync(path)
        writeFileSync(join(path,name.endsWith('abcdef')?'keep.txt':'Yue Setup 0.2.7.exe'),'')
        if(!name.endsWith('654321')) utimesSync(path,1,1)
    }
    symlinkSync(resolve(dir,'other'),join(dir,'Yue-update-111111'),'junction')
    await cleanupStaleUpdates(dir)
    assert.ok(!existsSync(join(dir,'Yue-update-123456')))
    for(const name of ['yue-update-abcdef','Yue-update-654321','other','Yue-update-111111']) assert.ok(existsSync(join(dir,name)))
    await cleanupStaleUpdates(join(dir,'absent'))
})
test('plaintext profile upgrades on save, media changes retain encryption, corrupt secrets fail closed',async t=>{
    const dataDir=temp(t),file=join(dataDir,'config.json')
    const codec:SecretCodec={encrypt:s=>Buffer.from(s).toString('base64'),decrypt:s=>{
        if(s==='broken') throw Error('private info')
        return Buffer.from(s,'base64').toString()
    }}
    const c=patchConfig(patchConfig(readConfig(dataDir),{apiKey:'first-secret'}),{provider:'deepseek',apiKey:'second-secret'})
    Object.assign(c.qq,{wsToken:'ws-secret',httpToken:'http-secret'})
    saveConfig(dataDir,c)
    const before=readConfig(dataDir,codec)
    assert.equal(before.qq.ownerQQ,'100000001')
    assert.deepEqual(before.qq.allowPrivate,[])
    const service=new DesktopService({dataDir,codec,smoke:true})
    try{
        await service.updateSettings({theme:'dark'})
        await service.pickCustomMedia('chat-bg','assets/icon.png')
    }finally{await service.close()}
    const raw=readFileSync(file,'utf8'),after=readConfig(dataDir,codec)
    assert.doesNotMatch(raw,/-secret/)
    assert.equal(raw.match(/dpapi:v1:/g)?.length,5)
    assert.deepEqual(after.providerProfiles,before.providerProfiles)
    assert.deepEqual(after.qq,before.qq)
    assert.equal(after.apiKey,'second-secret')
    assert.throws(()=>readConfig(dataDir),/SECRET_LOCKED/)
    const bad=JSON.parse(raw)
    bad.qq.wsToken='dpapi:v1:broken'
    writeFileSync(file,JSON.stringify(bad))
    assert.throws(()=>readConfig(dataDir,codec),/SECRET_LOCKED/)
    assert.equal(readFileSync(file,'utf8'),JSON.stringify(bad))
})
test('brain map redacts feedback and owner-only search separates desktop from QQ',async t=>{
    const dataDir=temp(t),s=new DesktopService({dataDir,smoke:true})
    try{
        const db=openDatabase(s.getState().dbPath)
        const thread='qq:private:100000001'
        try{
            db.exec("insert into threads values('qq:private:100000001','owner','qq',null,0),('qq:private:9','owner','qq',null,0)")
            for(const [i,id] of [thread,s.getState().threadId,'qq:private:9'].entries()){
                const body=i===0?JSON.stringify([{msgId:'1',text:'海风私聊'}]):i===1?'海风桌面':'海风其他'
                db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values(?,'owner',?,?,'user',?,?,1,1)").run('m'+i,id,i===1?'desktop':'qq','m'+i,body)
                indexLive(db,'owner','message','m'+i)
            }
            db.prepare("insert or replace into kv values('owner','qq.social_v2',?,1,1)").run(JSON.stringify({[thread]:{feedback:[{at:1,level:'warn',message:'错误 sk-secret123 C:/private/file'}]}}))
            db.prepare("insert into kv values('owner',?,'true',1,999)").run('reflection.'+thread+'.2026-12-19')
        }finally{db.close()}
        const map=s.getBrainMap()
        assert.equal(map.feedback.length,1)
        assert.doesNotMatch(JSON.stringify(map.feedback),/secret|private/)
        assert.equal(map.capabilities.find(c=>c.name==='每日轻反思')?.lastSuccessAt,999)
        assert.equal(map.capabilities.find(c=>c.name==='随机主动找你')?.runnable,false)
        const find=(channel:'all'|'qq'|'desktop')=>s.searchMemory({text:'海风',mode:'current',limit:10,channel}).map(h=>h.body)
        assert.deepEqual(find('qq'),['海风私聊'])
        assert.deepEqual(find('desktop'),['海风桌面'])
        assert.equal(find('all').length,2)
    }finally{await s.close()}
})
test('evening diary lease blocks boot requests, expires and cannot release its successor',async t=>{
    const db=memory(t),date='2026-12-20',threadId='qq:private:7'
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('qq:private:7','owner','qq','qq:private:7',0)")
    db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at) values('y','owner',?,'qq','user','y','你好',?,?)").run(threadId,shanghai(date),shanghai(date))
    const expired=claimDiary(db,date,['owner'],1)!
    const release=claimDiary(db,date,['owner','self'])!
    expired()
    const provider=new MockProvider()
    const input={threadId,principalId:'owner',asOf:shanghai(date,'23:01'),provider,target:'qq-reserved2' as const}
    assert.deepEqual(await catchUpDiary(db,input),[])
    assert.equal(provider.calls.length,0)
    release()
    await assert.rejects(catchUpDiary(db,input),/DIARY_NOT_WRITTEN/)
    assert.match(provider.calls[0]!.session,/:diary$/)
    assert.ok(claimDiary(db,date,['owner','self']))
})
