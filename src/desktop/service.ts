import {retentionProfile} from '../memory/retention.js'
import {expireOverdueCommitments,markCommitmentState,type ResolutionState} from '../memory/prospective.js'
import {latestPair,resolveDisputedCard,undoSupersedeCard,type Decision} from '../memory/temporal.js'
import {recent,messageIdentity} from '../adapters/snowluma/live.js'
import {batchRows} from '../context/wake.js'
import {redact} from '../domain/sensitive.js'
import {bundle,verifyRules} from '../import/assets.js'
import {hash} from '../domain/identity.js'
import {recoverChat} from '../context/builder.js'
import {ruleView} from '../domain/rules.js'
import {collectSecrets} from '../domain/sensitive.js'
import {Manager} from '../adapters/snowluma/manager.js'
import {createLauncher} from '../adapters/snowluma/launcher.js'
import {SlidingWindow} from '../delivery/gate.js'
import {recoverInflightDeliveries,listDeliveries} from '../delivery/outbox.js'
import {discoverSnowLumaConfig} from '../adapters/snowluma/client.js'
import {changeMedia,mediaResponse} from './media.js'
import {type SecretCodec,mediaKey,type Slot} from './config.js'
import {patchQq,type QqConfig} from './config.js'
import {mkdirSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {openDatabase} from '../db/open.js'
import {migrate} from '../db/migrate.js'
import {probeSqlite} from '../db/probe.js'
import {restorePortable,exportPortable} from '../db/portable-export.js'
import {backupDatabase} from '../db/backup.js'
import {one,rows,type Row,type RecallQuery} from '../domain/types.js'
import {resolveScope} from '../domain/policy.js'
import {changelog} from './changelog.js'
import {recall} from '../memory/recall.js'
import {importLegacy} from '../import/run.js'
import {budget,defaultContextWindow} from '../context/budget.js'
import {inspectContext} from '../context/builder.js'
import {compact,recoverCompressionJobs} from '../compression/compact.js'
import {bootstrapHandoff,runDailyReflection,scheduleDailyReflection} from '../reflection/daily.js'
import {scheduleMaintenance} from '../reflection/maintenance.js'
import {listModels,createProvider,request,type StreamEvents} from '../gateway/client.js'
import type {Provider} from '../gateway/providers.js'
import {getCacheHealth,getUsageSummary} from '../gateway/usage.js'
import {runChatTurn} from '../core/chat.js'
import {dataDirectory,readConfig,saveConfig,patchConfig,masked,type Patch} from './config.js'

const access={threadId:'desktop',principalId:'owner',target:'desktop' as const}
const limitOf=(n=100)=>Number.isSafeInteger(n)?Math.min(500,Math.max(1,n)):100
export type CardState='disputed'|'active'|'superseded'|'retired'
export type DiaryKind='diary'|'private_diary'
export class DesktopService {
    private readonly db
    private readonly dataDir
    private readonly dbPath
    private readonly backupDir
    private readonly daily
    private readonly maintenance
    private readonly access={...access}
    private qq:Manager
    private rate=new SlidingWindow()
    private config
    private tail=Promise.resolve()
    private chats=new Set<AbortController>()
    private readonly launch
    private notify?:((e:import("../adapters/snowluma/live.js").Activity)=>void)|undefined
    private readonly codec:SecretCodec|undefined
    private readonly requireEncryption
    constructor(opts:{requireEncryption?:boolean;codec?:SecretCodec|undefined;onLive?:NonNullable<DesktopService["notify"]>;dataDir?:string;dbPath?:string;smoke?:boolean;launcher?:ReturnType<typeof createLauncher>}={}){
        this.requireEncryption=opts.requireEncryption??false
        this.notify=opts.onLive
        this.launch=opts.launcher??createLauncher()
        this.dataDir=dataDirectory(opts.dataDir)
        this.codec=opts.codec
        this.config=readConfig(this.dataDir,this.codec,this.requireEncryption)
        this.config.ownerInitialized??=false
        this.dbPath=resolve(opts.dbPath||process.env.YUE_DB||this.config.dbPath||join(this.dataDir,'yue.db'))
        this.backupDir=join(this.dataDir,'backups')
        mkdirSync(this.backupDir,{recursive:true})
        mkdirSync(dirname(this.dbPath),{recursive:true})
        const db=this.db=openDatabase(this.dbPath)
        try{
            migrate(db)
            db.exec("insert or ignore into scopes values('owner','yue','owner','owner',0)")
            // Keep an existing desktop history attached. New profiles use desktop:main.
            this.access.threadId=one(db,`select id from threads where id in ('desktop','desktop:main')
                and channel='desktop' and scope='owner' order by id desc limit 1`).id??'desktop:main'
            db.prepare("insert or ignore into threads values(?,'owner','desktop',null,0)").run(this.access.threadId)
            const identity=resolveScope(db,this.access)
            if(identity.scope!=='owner'||!identity.desktop) throw Error('INVALID_DESKTOP')
            if(this.config.ownerInitialized||this.hasOwnerData()) this.bindOwner(this.config.qq.ownerQQ)
            expireOverdueCommitments(db,'owner',Date.now())
            recoverCompressionJobs(db)
            recoverChat(db)
            inspectContext(db,this.context())
            recoverInflightDeliveries(db)
            this.qq=this.manager()
            this.recoverSavedSettings()
            this.daily=opts.smoke?undefined:scheduleDailyReflection(db,()=>({...this.models(),ownerQQ:this.config.qq.ownerQQ}),job=>this.write(job))
            this.maintenance=scheduleMaintenance(db,()=>{
                const c=this.config.qq
                return {enabled:!opts.smoke&&c.enabled&&c.allowPrivate.includes(c.ownerQQ),ownerQQ:c.ownerQQ,models:()=>this.models()}
            },job=>this.write(job),Date.now,label=>this.qq.maintenanceNote(label))
        }catch(e){db.close();throw e}
        if(!opts.smoke&&this.config.qq.autoLaunchCompanion){
            void this.launchCompanion().then(result=>{
                for(const [name,status] of Object.entries(result)){
                    if(status==='missing') console.warn(name+' 自动拉起未找到路径，请检查 QQ 渠道配置')
                    if(status==='failed') console.warn(name+' 自动检测或启动失败，请检查权限')
                }
            }).catch(()=>console.warn('自动拉起 QQNT 与 SnowLuma 失败'))
        }
    }
    async launchCompanion(){
        await this.qq.suspend()
        const {qqntPath,snowlumaHomeDir,httpUrl}=this.config.qq
        const result=await this.launch({qqntPath,snowlumaHomeDir,httpPort:Number(new URL(httpUrl).port||80)})
        if(this.config.qq.enabled) void this.testSnowLuma().catch(()=>console.warn('SnowLuma 在线状态刷新失败'))
        return result
    }
    private compaction:import('./api.js').LiveCompaction|undefined
    private managerGeneration=0
    private manager(paused?:boolean){
        const managerGeneration=++this.managerGeneration
        return new Manager(this.db,this.config.qq,(signal,events)=>this.turnOptions(signal,events),()=>collectSecrets(this.config),this.rate,join(this.dataDir,'media','stickers'),event=>this.notify?.({...event,managerGeneration}),
            undefined,{onCompactProgress:({phase,step,totalSteps},label)=>{
                if(managerGeneration!==this.managerGeneration) return
                if(phase==='done'||phase==='failed'){
                    this.compaction=undefined
                    this.inspection=undefined
                    return
                }
                const startedAt=phase==='backup'?Date.now():this.compaction?.startedAt??Date.now()
                this.compaction={active:true,phase,label,startedAt,...(step&&totalSteps?{step,totalSteps}:{})}
            },revision:this.qq?.activityRevision??0,...(paused===undefined?{}:{paused}),searchEnabled:()=>this.config.webSearchEnabled})
    }
    private inspection:undefined|{key:string;until:number;value:ReturnType<typeof inspectContext>}
    private inspectLive(q:Parameters<typeof inspectContext>[1]){
        const key=()=>{
            const state=one(this.db,`select max(seq) seq,(select revision from kv where scope='owner' and key='assets.current') assets,(select revision from kv where scope='owner' and key=?) rev
                from messages where thread_id=? and scope='owner'`,'context.active.'+q.threadId,q.threadId)
            return JSON.stringify([q.threadId,this.config.model,this.config.softCompactTokens,this.config.keepRecentTurns,state.seq,state.rev,state.assets,this.config.webSearchEnabled,this.config.provider,this.config.autoCompact])
        }
        if(this.inspection&&this.inspection.until>Date.now()&&this.inspection.key===key()) return this.inspection.value
        const value=inspectContext(this.db,q)
        this.inspection={key:key(),until:Date.now()+2000,value}
        return value
    }
    getChangelog(){return changelog}
    getQqLive(){
        const live=this.qq.getQqLive()
        const threadId='qq:private:'+this.config.qq.ownerQQ
        const q={...this.context(),threadId,target:'qq-reserved2' as const,model:this.config.model}
        const exists=one(this.db,"select 1 ok from threads where id=? and scope='owner' and channel='qq'",threadId).ok
        const {tokens,uncompressedTurns,budget:{soft,usable}}=exists?this.inspectLive(q):
            {tokens:0,uncompressedTurns:0,budget:budget(q.config)}
        const cacheHitRate=live.activities.findLast(e=>e.round?.metrics)?.round?.cacheHitRate??null
        return {...live,managerGeneration:this.managerGeneration,context:{...(this.compaction?{compaction:{...this.compaction}}:{}),
            tokens,soft,usable,window:defaultContextWindow,uncompressedTurns,cacheHitRate,
            fillPercent:100*tokens/soft,windowPercent:100*tokens/defaultContextWindow,autoCompact:this.config.autoCompact}}
    }
    private memoryContext(){
        const threadId='qq:private:'+this.config.qq.ownerQQ
        return one(this.db,"select 1 ok from messages where thread_id=? and scope='owner' and channel='qq' limit 1",threadId).ok?
            {...this.context(),threadId,target:'qq-reserved2' as const}:this.context()
    }
    async fetchModels({provider,baseUrl,apiKey,clearApiKey}:{provider:Patch['provider'];baseUrl:string;apiKey:string;clearApiKey:boolean}){
        if(!provider||!baseUrl||provider==='mock') throw Error('INVALID_PROVIDER')
        const c=patchConfig(this.config,{provider,baseUrl,apiKey,clearApiKey})
        if(c.apiKey&&c.apiKeyOrigin!==URL.parse(c.baseUrl)?.origin) throw Error('KEY_ORIGIN_CHANGED')
        return listModels({provider:'openai-compatible',baseUrl:c.baseUrl,apiKey:c.apiKey})
    }
    getQqStatus(){return this.qq.status()}
    private hasOwnerData(){
        return one(this.db,`select exists(select 1 from threads where scope='owner' and channel='qq')
            or exists(select 1 from messages where scope='owner' and channel='qq')
            or exists(select 1 from qq_incoming)
            or exists(select 1 from memory_cards where scope='owner')
            or exists(select 1 from episodes where scope='owner')
            or exists(select 1 from kv where scope='owner' and (key='owner.bound_qq' or key like 'live.qq:%')) populated`).populated
    }
    private bindOwner(qq:string,reset=false){
        const bound=one(this.db,"select value_json from kv where scope='owner' and key='owner.bound_qq'").value_json
        if(bound&&JSON.parse(bound)===qq) return
        if(bound&&!reset) throw Error('OWNER_QQ_BOUND')
        this.db.prepare("insert into kv values('owner','owner.bound_qq',?,1,?) on conflict(scope,key) do update set value_json=excluded.value_json,revision=revision+1,updated_at=excluded.updated_at").run(JSON.stringify(qq),Date.now())
    }
    updateQqConfig({confirmOwnerReset,...p}:Partial<QqConfig>&{confirmOwnerReset?:boolean}){
        return this.write(async()=>{
            const next={...this.config,ownerInitialized:p.ownerQQ!==undefined||!!this.config.ownerInitialized,qq:patchQq(this.config.qq,p)}
            if(this.hasOwnerData()) this.bindOwner(this.config.qq.ownerQQ)
            this.db.exec('begin immediate')
            try{
                if(p.ownerQQ!==undefined) this.bindOwner(next.qq.ownerQQ,confirmOwnerReset===true)
                saveConfig(this.dataDir,next,this.codec,this.requireEncryption)
                this.db.exec('commit')
            }catch(error){this.db.exec('rollback');throw error}
            this.inspection=undefined
            if(Object.keys(p).length===1&&typeof p.maxPerDay==='number'){
                this.config.qq.maxPerDay=next.qq.maxPerDay
                return this.getSettings().qq
            }
            if(Object.keys(p).length===1&&typeof p.proactiveEnabled==='boolean'){
                this.config.qq.proactiveEnabled=p.proactiveEnabled
                return this.getSettings().qq
            }
            if(Object.keys(p).length===1&&typeof p.autoActiveOnStart==='boolean'){
                this.config.qq.autoActiveOnStart=p.autoActiveOnStart
                if(p.autoActiveOnStart&&next.qq.enabled) await this.qq.test()
                return this.getSettings().qq
            }
            const paused=this.qq.paused
            await this.qq.close()
            this.config=next
            this.qq=this.manager(paused)
            return this.getSettings().qq
        })
    }
    discoverSnowLuma(dir:string){
        const all=discoverSnowLumaConfig(dir)
        const found=all.find(c=>c.botUin===this.config.qq.botUin)??(all.length===1?all[0]:undefined)
        if(!found) throw Error('SELECT_BOT_UIN')
        return this.updateQqConfig({...found,snowlumaHomeDir:dir,enabled:false,legacyBridgeConfirmedStopped:false})
    }
    setQqMode(mode:'active'|'shadow'){return this.qq.setMode(mode)}
    testSnowLuma(){return this.qq.test()}
    listDeliveries(limit?:number){
        return listDeliveries(this.db,{channel:'qq',limit:limitOf(limit)}).map(r=>({
            id:String(r.delivery_id),thread:String(r.thread_id),action:String(r.action),state:String(r.state),
            attempts:Number(r.attempt_count),at:Number(r.updated_at),part:Number(r.part_no)
        }))
    }
    retryDelivery(id:string){return this.write(()=>this.qq.retry(id))}
    private write<T>(fn:()=>T|Promise<T>){
        const result=this.tail.then(fn)
        this.tail=result.then(()=>{},()=>{})
        return result
    }
    suspendQq(){return this.qq.suspend()}
    async close(){
        this.daily?.close()
        this.maintenance.close()
        await this.qq.suspend()
        for(const chat of this.chats) chat.abort()
        await this.tail
        await this.qq.close()
        if(this.db.isOpen) this.db.close()
    }
    private context(){
        return {...this.access,nodeHash:hash(JSON.stringify([this.config.provider,this.config.baseUrl])),model:this.config.model,asOf:Date.now(),webSearchEnabled:this.config.webSearchEnabled,config:{softThreshold:this.config.softCompactTokens,keepRecentTurns:this.config.keepRecentTurns}}
    }
    private models(events?:StreamEvents){
        const c={...this.config,provider:this.config.provider.startsWith('openai-compatible-')?'openai-compatible' as const:this.config.provider as import('../gateway/providers.js').Settings['provider']}
        if(c.provider!=='mock'&&c.apiKey&&c.apiKeyOrigin!==URL.parse(c.baseUrl)?.origin)
            throw Error('KEY_ORIGIN_CHANGED')
        const provider=createProvider({...c,stream:!!events},fetch,events)
        const background=createProvider({...c,model:c.utilityModel||c.model,stream:true})
        if(events&&c.provider==='mock'){
            const complete=provider.complete.bind(provider)
            provider.complete=async (r:Parameters<Provider['complete']>[0])=>{
                const reply=await complete(r)
                events.onReasoning?.('离线模拟思考')
                for(const char of reply.content){
                    await delay(12)
                    if(r.signal?.aborted) throw Error('ABORTED')
                    events.onDelta?.(char)
                }
                return reply
            }
        }
        return {...this.context(),dataDir:this.dataDir,recallSecrets:collectSecrets(this.config),provider,background,backupDir:this.backupDir}
    }
    private turnOptions(signal:AbortSignal,events?:StreamEvents){
        return {...this.models(events),signal,autoCompact:this.config.autoCompact}
    }
    getState(){
        return {dataDir:this.dataDir,dbPath:this.dbPath,threadId:this.access.threadId,busy:this.chats.size>0,model:this.config.model}
    }
    getDoctor(){return {...this.getState(),...probeSqlite(),searchMode:this.db.searchMode}}
    getSettings(){return masked(this.config)}
    mediaResponse(url:string,method='GET'){return mediaResponse(this.db,this.dataDir,this.config,url,method)}
    cachedImage(sha:string){return this.qq.cachedImage(sha)}
    pickCustomMedia(slot:Slot,source:string){
        return this.write(async()=>{
            if(!source) throw Error('INVALID_IMAGE')
            try{this.config=await changeMedia(this.dataDir,this.config,slot,source,this.codec,this.requireEncryption)}
            catch(e){throw Error(e instanceof Error&&e.message==='INVALID_IMAGE'?'INVALID_IMAGE':'MEDIA_IO')}
            return 'yue-media://custom/'+slot+'?v='+Date.now()
        })
    }
    clearCustomMedia(slot:Slot){
        return this.write(async()=>{this.config=await changeMedia(this.dataDir,this.config,slot,undefined,this.codec,this.requireEncryption)})
    }
    private recoverSavedSettings(){
        const {apiKey,recoveryId}=this.config
        if(!apiKey) return
        // Persist only a random settings revision. A crash after config rename can resume on startup.
        const revision=JSON.stringify(recoveryId??'v050')
        if(one(this.db,"select value_json from kv where scope='owner' and key='qq.recoveredSettings'").value_json===revision) return
        this.qq.recoverExhausted()
        this.db.prepare("insert or replace into kv values('owner','qq.recoveredSettings',?,1,?)").run(revision,Date.now())
    }
    updateSettings(patch:Patch){
        for(const slot of ['avatar-yue','avatar-user','chat-bg'] as const)
            if(Object.hasOwn(patch,mediaKey(slot))) throw Error('INVALID_CONFIG')
        return this.write(()=>{
            if(this.requireEncryption&&!this.codec&&patch.clearApiKey) throw Error('ENCRYPTION_UNAVAILABLE')
            const next=patchConfig(this.config,patch)
            if(next.apiKey&&(next.apiKey!==this.config.apiKey||next.provider!==this.config.provider||next.baseUrl!==this.config.baseUrl))
                next.recoveryId=randomUUID()
            saveConfig(this.dataDir,next,this.codec,this.requireEncryption)
            const modelKeys=['provider','model','utilityModel','baseUrl','apiKey','reasoningEffort','softCompactTokens'] as const
            if(modelKeys.some(k=>next[k]!==this.config[k]))
                this.db.prepare("delete from kv where scope='owner' and key glob 'maintenance.failure.compression.*'").run()
            this.inspection=undefined
            this.config=next
            this.maintenance.reset()
            this.daily?.reset()
            this.recoverSavedSettings()
            return this.getSettings()
        })
    }
    testConnection(){
        return this.write(async()=>{
            const {provider,...q}=this.models()
            await request(this.db,provider,{scope:'owner',threadId:q.threadId,asOf:q.asOf,turnId:randomUUID(),
                step:0,purpose:'verification',messages:[{role:'user',content:'Reply OK'}]})
            return {ok:true,model:provider.model}
        })
    }
    getHistory(limit?:number){
        const messages=rows(this.db,`select id,turn_id,role,body,occurred_at,json_extract(metadata_json,'$.failed') failed from messages
            where scope='owner' and thread_id=? and role in ('user','assistant') and json_type(metadata_json,'$.tool_calls') is null
            order by seq desc limit ?`,this.access.threadId,limitOf(limit)).reverse()
        return {messages,context:inspectContext(this.db,this.context())}
    }
    sendChat({text,...events}:{text:string}&StreamEvents){
        const controller=new AbortController()
        this.chats.add(controller)
        return this.write(async()=>{
            try{
                controller.signal.throwIfAborted()
                // A provider may stream reasoning before identifying a private tool call.
                // Release only the checked final step for network desktop providers.
                if(this.config.provider==='mock') return await runChatTurn(this.db,{...this.turnOptions(controller.signal,events),message:text})
                const secrets=this.qq.secrets()
                return await runChatTurn(this.db,{...this.turnOptions(controller.signal,{}),message:text,
                    onStep:(thought,_calls,final)=>{
                        if(final===undefined) return
                        events.onReasoning?.(redact(thought,secrets))
                        events.onDelta?.(redact(final,secrets))
                        controller.signal.throwIfAborted()
                    }})
            }catch(e){
                if(controller.signal.aborted) throw Error('ABORTED')
                throw e
            }finally{this.chats.delete(controller)}
        })
    }
    abortChat(){
        const active=this.chats.values().next().value
        active?.abort()
        return !!active
    }
    getBrainMap(){
        const c=this.config,q=c.qq
        const {counts,uncompressedTurns,budget}=this.inspectBrain()
        const secrets=this.qq.secrets()
        const clean=(value:string)=>redact(ruleView(value),secrets)
        const descriptions:Record<string,[string,string]>={
            v2:['二代聊天规矩','约定私聊语气、工具和发消息的节奏'],
            role:['玥角色卡','描述性格、经历与相处方式'],
            canon:['核心身份与禁词','固定身份信息并检查禁用措辞'],
            rules:['路由原则','记录旧版任务分流原则，供对照'],
            wake:['每轮唤醒提醒','保留旧桥唤醒时的四条提醒'],
            v1:['一代聊天规矩','仅作历史对照']
        }
        const assets=rows(this.db,`select a.kind,a.path,a.sha,a.raw,
            json_extract(m.entries,'$.'||a.kind)=a.sha as current
            from verbatim_assets a left join kv k on k.scope='owner' and k.key='assets.current'
            left join asset_manifests m on m.digest=json_extract(k.value_json,'$')
            order by current desc,a.kind,a.sha`).map(a=>{
            const [name,purpose]=descriptions[a.kind]??['封存原件','历史对照']
            const raw=Buffer.from(a.raw).toString('utf8'),body=clean(raw)
            return {kind:String(a.kind),name,purpose,path:clean(a.path),sha:String(a.sha),current:!!a.current,
                chars:Array.from(raw).length,body,redacted:body!==raw}
        })
        const social=one(this.db,"select value_json from kv where scope='owner' and key='qq.social_v2'")
        const thread='qq:private:'+q.ownerQQ
        const room=JSON.parse(social.value_json??'{}')[thread]
        const thoughts:Row[]=room?.thoughts??[]
        const recentFeedback:Row[]=Array.isArray(room?.feedback)?room.feedback:[]
        const feedback=recentFeedback.slice(-10).reverse().map(item=>({
            at:Number(item.at),level:['warn','warning','error'].includes(item.level)?String(item.level):'info',
            message:clean(String(item.message)).slice(0,500)
        }))
        const count=(category:string)=>thoughts.filter(t=>t.category===category&&t.expiresAt>Date.now()).length
        const stickers=Number(one(this.db,`select count(*) n from sticker_media m join stickers s on s.id=m.original
            where s.scope='owner' and m.state='available'`).n)
        const owner=q.allowPrivate.includes(q.ownerQQ),running=owner&&this.qq.status().canSend
        const configured=q.enabled&&owner
        const background=!!this.daily&&!!one(this.db,"select 1 ok from threads where scope='owner' and id=?",thread).ok
        const last=(pattern:string):number|null=>one(this.db,
            "select max(updated_at) at from kv where scope='owner' and key glob ? and key not like '%.retry'",pattern).at
        const deliveryAt=(action:string):number|null=>one(this.db,
            "select max(confirmed_at) at from deliveries where thread_id=? and channel='qq' and state='confirmed' and action=?",thread,action).at
        const diaryAt=one(this.db,`select max(at) at from (select max(e.created_at) at from episodes e join scopes s on e.scope=s.id
            where s.principal_id='owner' and s.brain_id='yue' and e.kind in ('diary','private_diary')
            group by (e.created_at+28800000)/86400000 having count(distinct e.kind)=2)`).at
        const capability=(name:string,detail:string,configured:boolean,ready=running,lastSuccessAt:number|null=null)=>
            ({name,detail,enabled:configured,configured,runnable:configured&&ready,lastSuccessAt})
        const capabilities=[
            capability('私聊分条连发','根据消息长度安排自然间隔',configured,running,deliveryAt('message')),
            capability('本地表情与主动收藏',stickers+' 张可用，可收藏收到的表情',configured&&stickers>0,running,deliveryAt('sticker')),
            capability('图片与转发理解','读取你发的图片、表情及合并转发',configured),
            capability('安全读链接','link_read 仅访问允许的公开页面',configured),
            capability('只读联网搜索','按需查询公开资料',c.webSearchEnabled&&configured),
            capability('随机主动找你','在空闲时随机发起聊天',q.proactiveEnabled&&configured,running,last('proactive.success.'+thread)),
            capability('定时闹钟醒来','按约定时间醒来',configured,running),
            capability('晚间 23:00 双日记','记录当天的两篇日记',configured,running,diaryAt),
            capability('开机 90 秒日记补写','启动后检查并补写遗漏的日记',configured,background),
            capability('每日轻反思','每晚 23:20 提取值得保留的记忆',true,!!this.daily,last('reflection.*.????-??-??')),
            capability('主题卡精炼','每周日 22:00 整理重复主题',configured,background,last('weekly.'+thread+'.*')),
            capability('自动无痛压缩','达到阈值后备份原话，保留最近对话',c.autoCompact,true)
        ]
        return {batchWindowSec:q.batchWindowMs/1000,keepRecentTurns:budget.keepRecentTurns,
            provider:c.provider,model:clean(c.model),effort:c.reasoningEffort,softCompactWan:budget.soft/10000,
            autoCompact:c.autoCompact,running,assets,capabilities,feedback,
            planned:['生图工作室','QQ 空间','视频分镜','B 站逛逛','QQ 语音发送','群聊模式'],
            memory:{...counts,uncompressedTurns,topics:count('activeTopic'),pending:count('pendingThought')}}
    }
    inspectBrain(){
        const counts=one(this.db,`select count(*) filter(where state='active') active,
            count(*) filter(where state in ('superseded','retired')) historical from memory_cards where scope='owner'`)
        const a=bundle(this.db)
        const rules=Object.entries({'qq-chat-v2':a?.preset,'roles/玥.md':a?.role,'canon.json':a?.canon})
            .map(([name,body])=>({name,chars:body?Array.from(body).length:0,sha:body?hash(body).slice(0,12):null}))
        return {...inspectContext(this.db,this.memoryContext()),ruleIntegrity:verifyRules(this.db),rules,counts:{active:Number(counts.active),historical:Number(counts.historical),
            diary:this.diaries('diary',0).count,private_diary:this.diaries('private_diary',0).count}}
    }
    triggerCompact(){
        return this.write(async()=>{
            const q={...this.models(),...this.memoryContext()},before=inspectContext(this.db,q)
            try{
                const result=await compact(this.db,{...q,onProgress:stage=>this.qq.compactProgress(stage)})
                const after=inspectContext(this.db,q)
                return {...result,oldRevision:before.revision,newRevision:after.revision,oldPrefixHash:before.prefixHash,newPrefixHash:after.prefixHash}
            }finally{
                this.compaction=undefined
            }
        })
    }
    refreshHandoff(){
        return this.write(async()=>{
            await bootstrapHandoff(this.db,{...this.models(),...this.memoryContext()})
            return this.inspectBrain()
        })
    }
    runReflection(){return this.write(()=>runDailyReflection(this.db,{...this.models(),...this.memoryContext(),force:true}))}
    searchMemory({text,mode,limit,channel='all'}:Pick<RecallQuery,'text'|'mode'|'limit'>&{channel?:'qq'|'desktop'|'all'}){
        if(!['qq','desktop','all'].includes(channel)) throw Error('INVALID_CONFIG')
        const qq='qq:private:'+this.config.qq.ownerQQ
        const threads=channel==='qq'?[]:[this.access.threadId]
        if(channel!=='desktop'&&one(this.db,"select 1 ok from threads where id=? and channel='qq' and scope='owner'",qq).ok)
            threads.push(qq)
        const seen=new Set<string>()
        const secrets=collectSecrets(this.config)
        const needle=text.trim().toLowerCase()
        const hits=threads.flatMap(threadId=>recall(this.db,{...this.context(),threadId,text,mode,limit:limitOf(limit)},{manual:true,factCap:limitOf(limit)}).flatMap(hit=>{
            const sql=hit.kind==='card'?"select body from memory_cards where scope='owner' and id=?":
                hit.kind==='message'?"select body from messages where scope='owner' and thread_id=? and role in ('user','assistant') and id=?":
                "select body from episodes where scope='owner' and (thread_id is null or thread_id=?) and kind!='private_diary' and id=?"
            if(threadId===qq&&hit.kind==='message'&&!one(this.db,"select 1 ok from messages where id=? and thread_id=? and role='user'",hit.id,qq).ok) return []
            const {body}=one(this.db,sql,...(hit.kind==='card'?[]:[threadId]),hit.id)
            if(!body) return []
            if(threadId===qq&&hit.kind==='message'){
                const batch=batchRows(body)
                if(batch.length){
                    const matches=batch.filter(m=>m.text.toLowerCase().includes(needle))
                    return (matches.length?matches:batch).map(m=>({...hit,id:'in:'+messageIdentity(m),body:redact(m.text,secrets),channel:'qq'}))
                }
            }
            return [{...hit,body:threadId===qq?redact(String(body),secrets):String(body),channel:threadId===qq?'qq':'desktop'}]
        }))
        if(channel!=='desktop'&&needle){
            const add=(id:string,raw:string,at:number)=>{
                const body=redact(raw,secrets)
                if(body.toLowerCase().includes(needle)) hits.push({id,body,channel:'qq',kind:'message',score:1,
                    validFrom:at,validTo:null,historical:mode==='historical',reasons:['原文匹配'],evidenceIds:[id]})
            }
            const candidates=Math.min(500,Math.max(50,limitOf(limit)*5))
            for(const r of rows(this.db,`with recent as materialized (
                select identity,body,occurred_at from qq_incoming indexed by qq_incoming_time
                where thread_id=? order by occurred_at desc limit 1000)
                select * from recent where instr(lower(body),?)>0 order by occurred_at desc limit ?`,qq,needle,candidates))
                add('in:'+r.identity,r.body,r.occurred_at)
            for(const m of recent(this.db,qq)) add('in:'+messageIdentity(m),m.text,Number(m.receivedAt))
            for(const r of rows(this.db,`with recent as materialized (
                select delivery_id,updated_at,payload_json from deliveries indexed by qq_confirmed_time
                where scope='owner' and thread_id=? and channel='qq' and state='confirmed' and action='message'
                order by updated_at desc limit 1000)
                select delivery_id,updated_at,json_extract(payload_json,'$.text') body from recent
                where json_type(payload_json,'$.text')='text' and instr(lower(body),?)>0
                order by updated_at desc limit ?`,qq,needle,candidates))
                add('out:'+r.delivery_id,r.body,r.updated_at)
        }
        return hits.sort((a,b)=>b.score-a.score).filter(hit=>{
            const key=hit.kind+':'+hit.id
            if(seen.has(key)) return false
            seen.add(key)
            return true
        }).slice(0,limitOf(limit))
    }
    completeCommitment(cardId:string){
        return this.write(()=>{
            const at=Date.now()
            if(typeof cardId!=='string'||!cardId.trim()||!one(this.db,`select 1 ok from memory_cards
                where scope='owner' and id=? and due_at is not null and resolution_state='open'`,cardId).ok||
                !markCommitmentState(this.db,{scope:'owner',cardId,state:'done',at})) throw Error('INVALID_CARD')
        })
    }
    listCards({state,limit}:{state?:CardState|'upcoming';limit?:number}={}){
        if(state!==undefined&&!['active','superseded','retired','disputed','upcoming'].includes(state)) throw Error('INVALID_CARD')
        const now=Date.now()
        const upcoming=state==='upcoming'
        const filter=upcoming?`state='active' and kind in ('commitment','event') and resolution_state='open'
            and created_at<=? and (valid_from is null or valid_from<=?) and (valid_to is null or valid_to>?)
            and due_at between ? and ? and (remind_window_end is null or remind_window_end>=?)
            order by due_at,id`:'(? is null or state=?) order by pinned desc,importance desc,updated_at desc'
        const args=upcoming?[now,now,now,now-86400000,now+48*3600000,now]:[state??null,state??null]
        const list=rows(this.db,`select id,kind,state,body,pinned,updated_at,subject_key,predicate_key,
            importance_tier,stability_days,last_reinforced_at,due_at as dueAt,resolution_state as resolutionState,
            confidence,mention_count,last_mention_at,superseded_by from memory_cards where scope='owner'
            and ${filter} limit ?`,...args,limitOf(limit))
        const conflict=this.db.prepare(`select id,body from memory_cards where scope='owner' and state='active'
            and subject_key=? and predicate_key=? order by created_at desc,id limit 1`)
        const pair=this.db.prepare(latestPair+" and n.scope='owner' and (n.id=? or p.id=?)")
        for(const c of list){
            if(c.state==='disputed') c.conflictWith=this.db.prepare("select id,body from memory_cards join card_conflicts on old_id=id where card_id=? and scope='owner' and state='active'").get(c.id)??conflict.get(c.subject_key,c.predicate_key)
            c.canUndo=!!pair.get(c.id,c.id)
        }
        return list.map(c=>{
            const {tier:importanceTier,cold}=retentionProfile(c,now)
            return Object.assign(c,{importanceTier,cold,dueAt:c.dueAt as number|null,resolutionState:c.resolutionState as ResolutionState})
        })
    }
    disputedCount(){
        return Number(one(this.db,"select count(*) n from memory_cards where scope='owner' and state='disputed'").n)
    }
    resolveDisputedCard(cardId:string,action:Decision){
        return this.write(()=>{
            if(typeof cardId!=='string'||!['adopt','keep_old','dismiss'].includes(action)) throw Error('INVALID_CARD')
            resolveDisputedCard(this.db,{scope:'owner',cardId,action,at:Date.now()})
        })
    }
    undoSupersedeCard(cardId:string){
        return this.write(()=>{
            if(typeof cardId!=='string') throw Error('INVALID_CARD')
            undoSupersedeCard(this.db,{scope:'owner',cardId,at:Date.now()})
        })
    }
    setCardPinned(cardId:string,pinned:boolean){
        return this.write(()=>{
            if(typeof pinned!=='boolean'||!this.db.prepare("update memory_cards set pinned=?,ttl_kind=case when ? then 'permanent' else ttl_kind end where scope='owner' and id=?").run(+pinned,+pinned,cardId).changes)
                throw Error('INVALID_CARD')
            return {cardId,pinned}
        })
    }
    private diaries(kind:DiaryKind,limit:number){
        const where=`from episodes e join scopes s on s.id=e.scope where s.brain_id='yue' and s.principal_id='owner'
            and s.kind=? and e.kind=? and (e.thread_id is null or e.thread_id=?)`
        const args=[kind==='diary'?'owner':'private_diary',kind,this.access.threadId]
        return {count:Number(one(this.db,'select count(*) n '+where,...args).n),
            items:limit?rows(this.db,'select e.id,e.body,e.created_at '+where+' order by e.created_at desc limit ?',...args,limit):[]}
    }
    listDiary({kind,unlockPrivate,limit}:{kind:DiaryKind;unlockPrivate?:boolean;limit?:number}){
        if(kind!=='diary'&&(kind!=='private_diary'||unlockPrivate!==true)) throw Error('PRIVATE_LOCKED')
        return this.diaries(kind,limitOf(limit)).items
    }
    getUsage({since,until}:{since?:number;until?:number}={}){
        return {health:getCacheHealth(this.db,'owner'),...getUsageSummary(this.db,{scope:'owner',since:since??0,until:until??Number.MAX_SAFE_INTEGER})}
    }
    exportPack(path:string){
        return this.write(()=>{
            if(!path.toLowerCase().endsWith('.yuepack')||resolve(path).toLowerCase()===this.dbPath.toLowerCase()) throw Error('PACK_INVALID')
            return exportPortable(this.db,path,this.config)
        })
    }
    restorePack(path:string){
        return this.write(async()=>{
            const paused=this.qq.paused
            const previous=this.config
            await this.qq.close()
            try{
                const backup=await restorePortable(this.db,path,this.dataDir,this.config.qq.ownerQQ,prefs=>{
                    const next=patchConfig(previous,prefs)
                    saveConfig(this.dataDir,next,this.codec,this.requireEncryption)
                    this.config=next
                })
                this.maintenance.reset()
                this.daily?.reset()
                this.inspection=undefined
                this.access.threadId=one(this.db,"select thread_id from messages where channel='desktop' and scope='owner' order by seq desc limit 1").thread_id??this.access.threadId
                return backup
            }catch(e){
                if(this.config!==previous){
                    saveConfig(this.dataDir,previous,this.codec,this.requireEncryption)
                    this.config=previous
                }
                throw e
            }finally{this.qq=this.manager(this.config!==previous||paused)}
        })
    }
    backupNow(){
        return this.write(async()=>{
            const path=join(this.backupDir,new Date().toISOString().replaceAll(':','-')+'-'+randomUUID()+'.db')
            return {path,...await backupDatabase(this.db,path)}
        })
    }
    importLegacy({sourceRoot,dryRun}:{sourceRoot:string;dryRun:boolean}){
        return this.write(async()=>{
            if(!sourceRoot.trim()||typeof dryRun!=='boolean') throw Error('INVALID_SOURCE')
            const databasePath=join(this.dataDir,'staging',randomUUID()+'.db')
            const r=await importLegacy({sourceRoot,dryRun,databasePath,ownerQQ:this.config.qq.ownerQQ,media:{destination:join(this.dataDir,'media','stickers')},strict:true,verifyAssets:true,timezone:'Asia/Shanghai'})
            return {dryRun,dataImport:r.dataImport,ruleSync:r.ruleSync,media:r.media,published:r.published,stagingPath:r.published?databasePath:null,sourceFiles:r.sourceFiles,
                sourceRecords:r.sourceRecords,mappedRecords:r.mappedRecords,quarantinedRecords:r.quarantinedRecords,
                preservation_pass:r.preservation_pass,semantic_pass:r.semantic_pass,privateIndexLeaks:r.privateIndexLeaks,missingKinds:r.missingKinds}
        })
    }
}
