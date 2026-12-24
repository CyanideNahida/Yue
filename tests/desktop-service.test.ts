import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {opts,temp} from './helpers.js'
import {DesktopService} from '../src/desktop/service.js'
import {readConfig,dataDirectory} from '../src/desktop/config.js'
import {parseSSE} from '../src/gateway/client.js'
import {openDatabase} from '../src/db/open.js'
import {insertCard} from '../src/memory/repository.js'
import {executeTool} from '../src/core/tools.js'
import {scanLegacySource} from '../src/import/manifest.js'

function desktop(t:TestContext){
    let service:DesktopService
    t.after(()=>service?.close())
    const dataDir=temp(t),dbPath=join(dataDir,'独立 库.db')
    service=new DesktopService({dataDir,dbPath})
    return service
}
test('desktop configuration, atomic UTF-8 persistence, masks, bounds and explicit removal',async t=>{
    const s=desktop(t),dir=s.getState().dataDir
    const defaults=s.getSettings()
    assert.equal(defaults.provider,'opencode-go')
    assert.equal(defaults.model,'deepseek-v4.1-flash')
    assert.equal(defaults.reasoningEffort,'high')
    assert.equal(defaults.softCompactTokens,120000)
    assert.equal(defaults.keepRecentTurns,16)
    assert.ok(defaults.autoCompact&&defaults.minimizeToTray)
    const apiKey='synthetic-key-4321'
    await s.updateSettings({apiKey,utilityModel:'后台模型',softCompactTokens:700000,keepRecentTurns:40})
    const saved=await s.updateSettings({apiKey:'',autoCompact:false})
    assert.ok(saved.hasApiKey&&saved.apiKeyTail.endsWith('4321'))
    assert.ok(!('apiKey' in saved))
    assert.ok(!JSON.stringify([saved,s.getDoctor(),s.getState()]).includes(apiKey))
    assert.equal(readConfig(dir).apiKey,apiKey)
    assert.equal(readConfig(dir).utilityModel,'后台模型')
    for(const p of [{softCompactTokens:59999},{softCompactTokens:700001},{keepRecentTurns:5},{keepRecentTurns:41},{keepRecentTurns:6.5}]){
        await assert.rejects(s.updateSettings(p),/INVALID_CONFIG/)
    }
    assert.deepEqual(s.getSettings(),saved)
    await s.updateSettings({provider:'deepseek',apiKey:''})
    assert.equal(s.getSettings().hasApiKey,false)
    await s.updateSettings({apiKey:'other-secret',reasoningEffort:'max'})
    await s.updateSettings({provider:'openai-compatible-2',baseUrl:'https://example.org',apiKey:'custom-secret'})
    assert.equal(readConfig(dir).providerProfiles.deepseek?.reasoningEffort,'max')
    assert.ok(!JSON.stringify(s.getSettings()).includes('other-secret'))
    await s.updateSettings({provider:'opencode-go'})
    assert.equal(s.getSettings().utilityModel,'后台模型')
    assert.equal(readConfig(dir).apiKey,apiKey)
    assert.equal((await s.updateSettings({clearApiKey:true})).hasApiKey,false)
    assert.equal(readConfig(dir).apiKey,'')
    assert.ok(!readFileSync(join(dir,'config.json'),'utf8').includes(apiKey))
})
test('desktop resolves YUE_HOME, YUE_DB and explicit path precedence',async t=>{
    const dir=temp(t),prior={...process.env}
    try{
        process.env.LOCALAPPDATA=dir
        delete process.env.YUE_HOME
        assert.equal(dataDirectory(),resolve(dir,'Yue','profiles','default'))
        process.env.YUE_HOME=dir
        process.env.YUE_DB=join(dir,'环境.db')
        const s=new DesktopService()
        assert.equal(s.getState().dataDir,resolve(dir))
        assert.equal(s.getState().dbPath,resolve(dir,'环境.db'))
        await s.close()
        delete process.env.YUE_DB
        const base=new DesktopService()
        assert.equal(base.getState().dbPath,resolve(dir,'yue.db'))
        await base.close()
    }finally{
        for(const key of ['YUE_HOME','YUE_DB','LOCALAPPDATA']){
            if(prior[key]===undefined) delete process.env[key]
            else process.env[key]=prior[key]
        }
    }
})
test('desktop serializes turns, streams deltas, cancels and releases writer',async t=>{
    const s=desktop(t)
    await s.updateSettings({provider:'mock'})
    let output='',thought=''
    const [first,second]=await Promise.all([
        s.sendChat({text:'海边散步',onDelta:v=>output+=v,onReasoning:v=>thought+=v}),
        s.sendChat({text:'海边散步'})
    ])
    assert.equal(first.reply,output)
    assert.ok(thought)
    assert.ok(second.recall.length)
    assert.deepEqual(s.getHistory().messages.map(m=>m.turn_id),[first.turnId,first.turnId,second.turnId,second.turnId])
    assert.equal(s.getUsage().calls,2)
    assert.equal(s.getUsage({until:1}).calls,0)
    await assert.rejects(s.sendChat({text:'取消',onDelta:()=>s.abortChat()}),/ABORTED/)
    assert.equal(s.getHistory(1).messages[0]?.failed,1)
    assert.equal(s.abortChat(),false)
    await s.sendChat({text:'恢复'})
    assert.equal(s.inspectBrain().uncompressedTurns,3)
    assert.equal((await s.testConnection()).ok,true)
})
test('SSE splits reasoning and answer without replaying tool arguments',async()=>{
    const chunks=[{reasoning_content:'思考'},{content:'答'},{content:'复'}]
    const response=new Response(chunks.map(delta=>'data: '+JSON.stringify({choices:[{delta}]})+'\n\n').join('')+'data: [DONE]\n\n')
    const output:string[]=[],thought:string[]=[]
    const result=await parseSSE(response,{onDelta:v=>output.push(v),onReasoning:v=>thought.push(v)})
    assert.deepEqual(output,['答','复'])
    assert.deepEqual(thought,['思考'])
    assert.equal(result.content,'答复')
})
test('desktop manual compaction, handoff, reflection, ledger and verified snapshot',async t=>{
    const s=desktop(t)
    await s.updateSettings({provider:'mock',keepRecentTurns:6,autoCompact:false})
    assert.equal((await s.triggerCompact()).changed,false)
    for(let i=0;i<7;i++) await s.sendChat({text:'测试 '+i})
    const c=await s.triggerCompact()
    assert.ok(c.changed)
    assert.equal(c.newRevision,c.oldRevision+1)
    assert.notEqual(c.oldPrefixHash,c.newPrefixHash)
    assert.equal(s.inspectBrain().uncompressedTurns,6)
    assert.equal(s.getUsage().byPurpose.compression?.calls,3)
    assert.equal((await s.refreshHandoff()).revision,c.newRevision+1)
    await s.runReflection()
    assert.equal(s.getUsage().byPurpose.reflection?.calls,2)
    const backup=await s.backupNow()
    assert.ok(backup.integrityCheck&&existsSync(backup.path))
    assert.equal(backup.foreignKeyViolations,0)
    assert.ok(backup.path.startsWith(join(s.getState().dataDir,'backups')))
})
test('desktop soft threshold invokes automatic compression only beyond retention',async t=>{
    const s=desktop(t)
    await s.updateSettings({provider:'mock',keepRecentTurns:6,softCompactTokens:60000})
    for(let i=0;i<6;i++) await s.sendChat({text:'短消息'})
    const result=await s.sendChat({text:'海'.repeat(60100)})
    assert.ok(result.compression?.changed)
    assert.equal(s.inspectBrain().uncompressedTurns,6)
})
test('desktop explicit private unlock, search isolation and pinned cards',async t=>{
    const s=desktop(t),db=openDatabase(s.getState().dbPath)
    const q={threadId:s.getState().threadId,principalId:'owner',asOf:Date.now()}
    try{
        executeTool(db,q,'diary_write',{body:'海风吹过',private:false})
        executeTool(db,{...q,diaryCheck:true},'diary_write',{body:'隐秘海风',private:true})
        db.prepare("insert into verbatim_assets values('v2','qq-chat-v2.patch.yml',?,?,?, ?,null)")
            .run('a'.repeat(64),Buffer.from('完整原件\r\n  保留空格\n'),'仅提取段落','b'.repeat(64))
        insertCard(db,{id:'a',scope:'owner',body:'海风',createdAt:1,kind:'event'})
    }finally{db.close()}
    assert.throws(()=>s.listDiary({kind:'private_diary'}),/PRIVATE_LOCKED/)
    assert.throws(()=>s.listDiary({kind:'private_diary',unlockPrivate:1 as unknown as boolean}),/PRIVATE_LOCKED/)
    assert.equal(s.listDiary({kind:'private_diary',unlockPrivate:true})[0]?.body,'隐秘海风')
    assert.equal(s.listDiary({kind:'diary'})[0]?.body,'海风吹过')
    assert.equal(s.inspectBrain().counts.private_diary,1)
    assert.equal(s.getSettings().qq.autoActiveOnStart,false)
    await s.updateSettings({model:'map-model',apiKey:'key-hidden',webSearchEnabled:false,keepRecentTurns:12})
    await s.updateQqConfig({batchWindowMs:4500,httpToken:'http-hidden',wsToken:'ws-hidden',autoActiveOnStart:true})
    const map=s.getBrainMap()
    assert.equal(map.assets[0]?.body,'完整原件\r\n  保留空格\n')
    assert.deepEqual([map.memory.private_diary,map.batchWindowSec,map.keepRecentTurns,map.model],[1,4.5,12,'map-model'])
    assert.equal(map.capabilities.find(c=>c.name==='只读联网搜索')?.enabled,false)
    assert.equal(map.capabilities.length,12)
    assert.equal(map.planned.length,6)
    assert.doesNotMatch(JSON.stringify(map),/隐秘海风|key-hidden|http-hidden|ws-hidden|apiKey|httpToken|wsToken/)
    for(const mode of ['current','historical'] as const){
        const hits=s.searchMemory({text:'海风',mode,limit:10})
        assert.ok(hits.some(h=>h.body==='海风吹过'))
        assert.doesNotMatch(JSON.stringify([hits,s.inspectBrain(),s.getHistory()]),/隐秘海风/)
    }
    await s.setCardPinned('a',true)
    assert.equal(s.listCards({state:'active'})[0]?.pinned,1)
    await s.setCardPinned('a',false)
    assert.equal(s.listCards()[0]?.pinned,0)
    await assert.rejects(s.setCardPinned('missing',true))
})
test('desktop legacy preflight and staging leave source and live DB unchanged',async t=>{
    const s=desktop(t),{sourceRoot}=opts(s.getState().dataDir)
    const before=await scanLegacySource(sourceRoot)
    const preview=await s.importLegacy({sourceRoot,dryRun:true})
    assert.equal(preview.stagingPath,null)
    assert.ok(!existsSync(join(s.getState().dataDir,'media')))
    assert.equal(preview.media.available,1)
    assert.ok(!existsSync(join(s.getState().dataDir,'staging')))
    const report=await s.importLegacy({sourceRoot,dryRun:false})
    assert.ok(report.published&&report.stagingPath&&existsSync(report.stagingPath))
    assert.equal(report.sourceRecords,preview.sourceRecords)
    assert.ok(!JSON.stringify(report).includes(sourceRoot))
    assert.equal((await scanLegacySource(sourceRoot)).digest,before.digest)
    assert.equal(s.listCards().length,0)
})

test('legacy top-level key stays with its provider after restart',async t=>{
    let s:DesktopService
    t.after(()=>s?.close())
    const dir=temp(t)
    writeFileSync(join(dir,'config.json'),JSON.stringify({provider:'deepseek',model:'old',apiKey:'legacy-key-8723'}))
    s=new DesktopService({dataDir:dir,dbPath:join(dir,'local.db')})
    assert.equal(s.getSettings().providerProfiles.deepseek?.apiKeyTail,'••••8723')
    assert.equal((await s.updateSettings({provider:'opencode-go'})).hasApiKey,false)
    assert.equal(readConfig(dir).providerProfiles.deepseek?.apiKey,'legacy-key-8723')
    assert.equal((await s.updateSettings({provider:'deepseek'})).model,'old')
    await s.updateSettings({baseUrl:'https://untrusted.invalid'})
    await assert.rejects(s.testConnection(),/KEY_ORIGIN_CHANGED/)
})
