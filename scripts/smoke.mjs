import {randomUUID} from 'node:crypto'
import electron from 'electron'
import {spawnSync} from 'node:child_process'
import {rmSync,copyFileSync,mkdirSync,mkdtempSync,readFileSync,existsSync,writeFileSync} from 'node:fs'
import {resolve,join} from 'node:path'
mkdirSync('var',{recursive:true})
const dir=mkdtempSync(resolve('var','玥 烟测-')),out=join(dir,'smoke.json')
process.once('exit',()=>rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:150}))
// Isolated, synthetic owner. Never connect to a live QQ account.
const {openDatabase}=await import('../dist/src/db/open.js')
const {migrate}=await import('../dist/src/db/migrate.js')
const {syncAssets}=await import('../dist/src/import/assets.js')
const {DeliveryOutbox,Rejected}=await import('../dist/src/delivery/outbox.js')
const db=openDatabase(join(dir,'synthetic.db'))
try{
    migrate(db)
    const threadId='qq:private:10001'
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('qq:private:10001','owner','qq','qq:private:10001',0)")
    const files={
        'roles/玥.md':'# 玥\n喜欢听海浪的声音。',
        'persona/canon.json':readFileSync('fixtures/synthetic/旧 桥/persona/canon.json'),
        'RULES.md':'仅用于离线演示',
        ...Object.fromEntries(['qq-chat','qq-chat-v2'].map(k=>['plugins/qq-agent-presets/presets/'+k+'.patch.yml','- id: persona\n  prefix: |-\n    你好，{{model}}。\n    听对方说完再回应。']))
    }
    for(const [path,body] of Object.entries(files)){
        mkdirSync(join(dir,'fixture',path,'..'),{recursive:true})
        writeFileSync(join(dir,'fixture',path),body)
    }
    await syncAssets(db,join(dir,'fixture'))
    const {record,recorder}=await import('../dist/src/adapters/snowluma/live.js')
    const now=Date.now()
    const receive=(id,age,text)=>record(db,threadId,{msgId:id,sourceKey:id,receivedAt:now-age,text,speaker:'10001',at:false,poke:false})
    receive('3',320000,'今天的晚霞像一杯橘子汽水')
    receive('4',315000,'我在下班路上拍了好多张')
    receive('6',26000,'玥，今晚去海边散步吗？')
    receive('7',22000,'带上相机，正好去看月亮')
    const {insertCard}=await import('../dist/src/memory/repository.js')
    const {executeTool}=await import('../dist/src/core/tools.js')
    db.exec("insert into threads values('desktop:main','owner','desktop',null,0)")
    for(const [i,body] of ['他喜欢在傍晚沿着海岸散步，拍下日落。','周末一起去海边，带相机和一件外套。'].entries())
        insertCard(db,{scope:'owner',id:'card'+i,kind:i?'commitment':'preference',body,pinned:!i,dueAt:i?now+3600000:undefined,createdAt:now-3600000})
    insertCard(db,{scope:'owner',id:'review',kind:'preference',body:'他现在更喜欢清晨去海边。',createdAt:now-1000})
    db.exec(`update memory_cards set subject_key='user',predicate_key='散步时间' where id in ('card0','review');
        update memory_cards set state='disputed' where id='review'`)
    for(const hidden of [false,true]) executeTool(db,{principalId:'owner',threadId:'desktop:main',asOf:now-3600000,diaryCheck:true},'diary_write',
        {body:hidden?'SYNTHETIC_PRIVATE_ONLY':'今天他把晚霞比作橘子汽水。我想起海边那阵带着咸味的风。',private:hidden})
    const {recordUsage}=await import('../dist/src/gateway/usage.js')
    for(const [i,purpose] of ['chat','compression','reflection'].entries()){
        recordUsage(db,{scope:'owner',threadId,provider:'mock',model:'mock',requestId:'demo'+i,turnId:'demo'+i,step:0,attempt:0,purpose,
            at:now-3600000,usage:{prompt_tokens:[24700,8100,2150][i],prompt_cache_hit_tokens:[19200,5400,1080][i],
                completion_tokens:[1640,876,420][i],reasoning_tokens:[872,480,212][i]}})
    }
    const activities=[
        [-22000,'received','收到你的 QQ 消息'],[-22000,'batch','等待连发合并中（约 20 秒）'],
        [-2000,'thinking','正在思考…'],[-1200,'action','查记忆'],[-300,'action','发消息'],
        [0,'confirmed','已送达第 1 条'],[0,'complete','已送达 1 条 · 2.0 秒 · 缓存命中 60%','召回 1 条相关记忆。查记忆 → 发消息 → 已送达 1 条']
    ].map(([delta,kind,label,summary])=>({id:randomUUID(),at:Date.now()+delta,kind,label,summary}))
    const round={id:randomUUID(),receivedAt:now-163000,startedAt:now-143000,waitMs:141000,modelMs:2000,finishedAt:now,cacheHitRate:0.6,incoming:'玥，今晚去海边散步吗？\n带上相机，正好去看月亮',due:now-143000,delivered:2,
        recall:[{label:'记忆卡',terms:['海岸'],rank:.82,timeLabel:'昨天',body:'他喜欢在傍晚沿着海岸散步，拍下日落。'},{label:'旧消息',body:'上次风大，你还把袖子借我了'},{label:'这次没提',omission:'repeat_cooldown',body:'刚想起过，先缓几轮'}],start:now-163000,reason:'你的新消息',steps:[],metrics:'缓存命中率 60% · 模型 14 token/s · 含等待 141 秒'}
    const step=recorder(round,[])
    step('他约我今晚散步。\n看看上次去海边的时候聊了什么。',[{name:'memory_search',arguments:'{"text":"海边"}'}])
    step('上次风大，这次记得带件外套。',[{name:'qq_send_message',arguments:'{"text":"好呀，等我拿件外套"}'},{name:'qq_mark_read',arguments:'{"throughSeq":1}'}])
    for(const durationMs of [45000,46000,50000]){
        step('',[{name:'qq_wait_for_messages',arguments:'{}'}])
        Object.assign(round.steps.at(-1),{durationMs,status:'done'})
    }
    step('',[],'他约我去海边。我答应了，还记得上次他把袖子借给我的事。')
    activities.splice(0,7,{id:randomUUID(),revision:1,at:Date.now(),kind:'round',label:'已完成 · 用时 2 分 23 秒',round})
    activities.unshift(...[26*3600000,180000,120000].map(age=>({id:randomUUID(),revision:1,at:now-age,
        kind:'check',label:'主动检查：冷却中',summary:''})))
    db.prepare("insert into kv values('owner',?,?,1,?)").run('activity.'+threadId,JSON.stringify(activities),Date.now())
    const outbox=new DeliveryOutbox(db)
    const bubbles=['演示','演示','演示','橘子汽水！','那云朵是不是上面那层气泡呀','好呀，等我拿件外套','上次风大，你还把袖子借我了']
    for(const [partNo,text] of bubbles.entries()){
        const id=outbox.enqueue({scope:'owner',threadId,partNo:partNo<3?partNo:(partNo-3)%2,turnId:partNo<3?'receipt':partNo<5?'sunset':'walk',action:'message',payload:{text}})
        if(partNo) await outbox.send(id,async()=>{if(partNo===1) throw new Rejected();if(partNo===2) throw Error();return String(1000+partNo)})
        const time=now-[460000,450000,440000,284000,277000,1300,500][partNo]
        db.prepare('update deliveries set updated_at=?,created_at=? where delivery_id=?').run(time,time,id)
    }
}finally{db.close()}
const env={...process.env,TEMP:dir,TMP:dir,LOCALAPPDATA:dir,APPDATA:dir,YUE_HOME:dir,YUE_DB:''}
delete env.ELECTRON_RUN_AS_NODE
const result=spawnSync(electron,[process.argv[2]||'.','--smoke-test','--data-dir',dir,'--user-data-dir='+join(dir,'electron'),'--smoke-out',out,'--screenshots'],{env,stdio:'inherit',timeout:90000})
console.log(out)
const report=existsSync(out)?JSON.parse(readFileSync(out,'utf8')):null
console.log(JSON.stringify({ok:report?.ok,qqSafe:report?.qqSafe,errors:report?.errors}))
process.exitCode=result.status===0&&report?.ok&&report.qqSafe?0:1
if(!process.exitCode&&process.argv[2]===undefined){
    const target=resolve('var','M9')
    mkdirSync(target,{recursive:true})
    for(const name of ['live','qq','brain','usage','settings','map','live-light','settings-dark','live-dark','live-680','upcoming','upcoming-empty']){
        copyFileSync(join(dir,name+'.png'),join(target,name+'.png'))
    }
    console.log('12 screenshots:',target)
}
