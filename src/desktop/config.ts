import {existsSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {validExe} from '../adapters/snowluma/launcher.js'
import {efforts,providers,type Settings} from '../gateway/providers.js'

export const buildLabel='wave2'
export const qqDefaults={
    qqntPath:'',autoLaunchCompanion:false,autoActiveOnStart:false,
    enabled:false,mode:'shadow' as const,httpUrl:'http://127.0.0.1:3000',wsUrl:'ws://127.0.0.1:3001',
    httpToken:'',wsToken:'',ownerQQ:'100000001',botUin:'',allowPrivate:[] as string[],allowGroups:[] as string[],
    legacyConsolePort:3100,legacyBridgeConfirmedStopped:false,snowlumaHomeDir:'',batchWindowMs:20000,proactiveEnabled:true,checkIntervalMinMs:1200000,checkIntervalMaxMs:1800000,idleThresholdMs:480000,probability:0.4,minGapMs:5400000,maxPerDay:6
}
export type QqConfig=typeof qqDefaults
export function patchQq(old:QqConfig,p:Partial<QqConfig>){
    const c={...old}
    for(const key of Object.keys(qqDefaults) as (keyof QqConfig)[]){
        if(key==='mode'||!Object.hasOwn(p,key)) continue
        const v=p[key]
        if(typeof v!==typeof qqDefaults[key]) throw Error('INVALID_QQ_CONFIG')
        Object.assign(c,{[key]:v})
    }
    if(c.qqntPath&&!validExe(c.qqntPath)) throw Error('INVALID_QQNT_PATH')
    for(const list of [c.allowGroups,c.allowPrivate,[c.ownerQQ,...(c.botUin?[c.botUin]:[])]]){
        if(!Array.isArray(list)||!list.every(id=>typeof id==='string'&&/^[1-9]\d{0,15}$/.test(id))) throw Error('INVALID_QQ_ID')
    }
    for(const k of ['http','ws'] as const){
        const key=`${k}Url` as const
        const u=URL.parse(c[key])
        if(!u||u.protocol!==k+':'||!['127.0.0.1','localhost','[::1]'].includes(u.hostname)||u.username||u.password||u.search||u.hash)
            throw Error('INVALID_QQ_URL')
        c[key]=u.href.replace(/\/$/,'')
        if(c[key]!==old[key]&&!p[`${k}Token`]) c[`${k}Token`]=''
    }
    if(![c.checkIntervalMinMs,c.checkIntervalMaxMs,c.idleThresholdMs,c.minGapMs,c.maxPerDay].every(Number.isSafeInteger)||
        c.checkIntervalMinMs<60000||c.checkIntervalMaxMs<c.checkIntervalMinMs||c.idleThresholdMs<0||
        c.minGapMs<600000||c.maxPerDay<1||!(c.probability>=0&&c.probability<=1)) throw Error('INVALID_QQ_CONFIG')
    if(!Number.isInteger(c.legacyConsolePort)||c.legacyConsolePort<1||c.legacyConsolePort>65535||
        !Number.isInteger(c.batchWindowMs)||c.batchWindowMs<0||c.batchWindowMs>600000) throw Error('INVALID_QQ_CONFIG')
    return c
}
export type Effort=NonNullable<Settings['reasoningEffort']>
type Profile={baseUrl:string;model:string;utilityModel:string;reasoningEffort:Effort;apiKey:string;apiKeyOrigin?:string}
export const mediaKeys={'avatar-yue':'yueAvatar','avatar-user':'userAvatar','chat-bg':'chatBg'} as const
export type Slot=keyof typeof mediaKeys
export function validMediaName(slot:string,name:string){
    return name.startsWith(slot)&&/^(?:-\d{1,16}-[a-f0-9-]{36})?\.(png|jpg|webp|gif|bmp|avif)$/.test(name.slice(slot.length))
}
export function mediaKey(slot:Slot){
    if(typeof slot!=='string'||!Object.hasOwn(mediaKeys,slot)) throw Error('INVALID_SLOT')
    return mediaKeys[slot]
}
export interface Config {
    ownerInitialized?:boolean
    yueAvatar?:string
    userAvatar?:string
    chatBg?:string
    chatBgFit:'ambient'|'contain'|'cover'
    chatBgPosition:number
    chatBgOpacity?:number
    chatBgBlur?:number
    traceLevel:'minimal'|'standard'|'detailed'
    showActivity:boolean
    theme:'navy'|'dark'|'light'
    webSearchEnabled:boolean
    recoveryId?:string
    providerProfiles:Record<string,Profile>
    qq:QqConfig
    provider:Settings['provider']|`openai-compatible-${number}`
    baseUrl:string
    model:string
    reasoningEffort:NonNullable<Settings['reasoningEffort']>
    apiKey:string
    apiKeyOrigin?:string
    utilityModel:string
    softCompactTokens:number
    keepRecentTurns:number
    autoCompact:boolean
    minimizeToTray:boolean
    updateDir:string
    dbPath:string
}
export type Patch=Partial<Omit<Config,'recoveryId'|'ownerInitialized'|'apiKeyOrigin'|'qq'|'providerProfiles'>>&{clearApiKey?:boolean}
const defaults:Config={
    traceLevel:'standard',showActivity:true,theme:'navy',webSearchEnabled:true,yueAvatar:'',userAvatar:'',chatBg:'',chatBgFit:'ambient',chatBgPosition:50,chatBgOpacity:0.35,chatBgBlur:2,
    providerProfiles:{},qq:qqDefaults,provider:'opencode-go',baseUrl:providers['opencode-go'].baseUrl,model:providers['opencode-go'].model,
    reasoningEffort:'high',apiKey:'',utilityModel:'',softCompactTokens:120000,keepRecentTurns:16,
    autoCompact:true,minimizeToTray:true,updateDir:'',dbPath:''
}
export function dataDirectory(dir?:string){
    const home=dir||process.env.YUE_HOME||(process.env.LOCALAPPDATA&&join(process.env.LOCALAPPDATA,'Yue','profiles','default'))
    if(!home) throw Error('NO_DATA_DIRECTORY')
    return resolve(home)
}
export function patchConfig(old:Config,p:Patch){
    const id=p.provider??old.provider
    if(typeof id!=='string'||!Object.hasOwn(providers,id)&&!/^openai-compatible-(?:[2-9]|\d{2,})$/.test(id)) throw Error('INVALID_PROVIDER')
    const profiles={...old.providerProfiles}
    profiles[old.provider]=profile(old)
    const next:Config={...old,ownerInitialized:old.ownerInitialized??false,providerProfiles:profiles}
    if(id!==old.provider){
        const preset=providers[id as keyof typeof providers]??providers['openai-compatible']
        delete next.apiKeyOrigin
        Object.assign(next,profiles[id]??{baseUrl:preset.baseUrl,model:preset.model,utilityModel:'',reasoningEffort:'high',apiKey:''})
    }
    for(const k of Object.keys(defaults) as (keyof Omit<Config,'recoveryId'|'apiKeyOrigin'|'ownerInitialized'>)[]){
        if(k==='qq'||k==='providerProfiles'||!Object.hasOwn(p,k)) continue
        const value=p[k]
        if(typeof value!==typeof defaults[k]) throw Error('INVALID_CONFIG')
        if(k==='apiKey'&&!String(value).trim()) continue
        Object.assign(next,{[k]:typeof value==='string'?value.trim():value})
    }
    for(const [slot,key] of Object.entries(mediaKeys)){
        const file=next[key]
        if(file&&!validMediaName(slot,file)) throw Error('INVALID_CONFIG')
    }
    if(!['minimal','standard','detailed'].includes(next.traceLevel)) throw Error('INVALID_CONFIG')
    if(!['ambient','contain','cover'].includes(next.chatBgFit)||!Number.isInteger(next.chatBgPosition)||next.chatBgPosition<0||next.chatBgPosition>100) throw Error('INVALID_CONFIG')
    if(!(next.chatBgOpacity!>=0.15&&next.chatBgOpacity!<=0.9&&next.chatBgBlur!>=0&&next.chatBgBlur!<=12)) throw Error('INVALID_CONFIG')
    if(p.clearApiKey===true) next.apiKey=''
    const valid=(v:number,min:number,max:number)=>Number.isInteger(v)&&v>=min&&v<=max
    if(!['navy','dark','light'].includes(next.theme)||!valid(next.softCompactTokens,60000,700000)||!valid(next.keepRecentTurns,6,40)||
        !['off','low','medium','high','max'].includes(next.reasoningEffort))
        throw Error('INVALID_CONFIG')
    if(!efforts(id,next.model).includes(next.reasoningEffort)) next.reasoningEffort='high'
    if(next.baseUrl){
        const url=URL.parse(next.baseUrl)
        if(!url||!['https:','http:'].includes(url.protocol)||url.password||url.username||url.search||url.hash)
            throw Error('INVALID_URL')
    }
    if(!next.apiKey) delete next.apiKeyOrigin
    else if(p.apiKey?.trim()) next.apiKeyOrigin=URL.parse(next.baseUrl)?.origin??''
    profiles[id]=profile(next)
    return next
}
function profile({baseUrl,model,utilityModel,reasoningEffort,apiKey,apiKeyOrigin}:Profile):Profile{
    return {baseUrl,model,utilityModel,reasoningEffort,apiKey,...(apiKeyOrigin!==undefined?{apiKeyOrigin}:{})}
}
export type SecretCodec={encrypt(plain:string):string;decrypt(cipher:string):string}
const prefix='dpapi:v1:'
function transformSecrets(data:Config,codec:SecretCodec|undefined,writing:boolean,locked=false){
    function convert(value:string){
        if(!value) return value
        if(writing&&!codec){
            if(locked) throw Error('ENCRYPTION_UNAVAILABLE')
            return value
        }
        try{
            if(writing&&codec){
                const encoded=codec.encrypt(value)
                if(encoded) return prefix+encoded
            }else{
                if(!value.startsWith('dpapi:')) return value
                if(locked&&!codec&&value.startsWith(prefix)) return ''
                if(codec&&value.startsWith(prefix)){
                    const decoded=codec.decrypt(value.slice(prefix.length))
                    if(decoded) return decoded
                }
            }
        }catch{/* Keep OS and provider errors private. */}
        throw Error('SECRET_LOCKED')
    }
    if(data.apiKey) data.apiKey=convert(data.apiKey)
    for(const profile of Object.values(data.providerProfiles??{})) if(profile.apiKey) profile.apiKey=convert(profile.apiKey)
    if(data.qq){
        if(data.qq.httpToken) data.qq.httpToken=convert(data.qq.httpToken)
        if(data.qq.wsToken) data.qq.wsToken=convert(data.qq.wsToken)
    }
}
export function readConfig(dir:string,codec?:SecretCodec,requireEncryption=false){
    const file=join(dir,'config.json')
    if(!existsSync(file)) return {...defaults,qq:{...qqDefaults}}
    const data=JSON.parse(readFileSync(file,'utf8'))
    const initialized=data.ownerInitialized===true||data.ownerInitialized===undefined&&(
        !!data.apiKey||Object.values(data.providerProfiles??{}).some((v:any)=>!!v?.apiKey)||
        ['provider','baseUrl','model'].some(k=>data[k]!=null&&data[k]!==defaults[k as keyof Config])||
        Object.entries(data.qq??{}).some(([k,v])=>Object.hasOwn(qqDefaults,k)&&JSON.stringify(v)!==JSON.stringify(qqDefaults[k as keyof QqConfig])))
    transformSecrets(data,codec,false,requireEncryption)
    const config=patchConfig(defaults,data)
    if(typeof data.recoveryId==='string') config.recoveryId=data.recoveryId
    config.ownerInitialized=initialized
    config.qq=patchQq(qqDefaults,data.qq??{})
    if(typeof data.apiKeyOrigin==='string') config.apiKeyOrigin=data.apiKeyOrigin
    for(const [id,value] of Object.entries(data.providerProfiles??{})){
        if(id===config.provider) continue
        const v=value as Profile
        const c=patchConfig(defaults,{...profile(v),provider:id as Config['provider']})
        if(typeof v.apiKeyOrigin==='string') c.apiKeyOrigin=v.apiKeyOrigin
        config.providerProfiles[id]=profile(c)
    }
    config.providerProfiles[config.provider]=profile(config)
    return config
}
export function saveConfig(dir:string,c:Config,codec?:SecretCodec,requireEncryption=false){
    const disk=structuredClone(c)
    // Direct full-profile saves provision the owner. Desktop preferences explicitly carry false.
    disk.ownerInitialized??=true
    transformSecrets(disk,codec,true,requireEncryption)
    // Locked secrets never enter runtime config. Copy only existing envelopes from disk.
    const file=join(dir,'config.json')
    if(requireEncryption&&!codec&&existsSync(file)){
        const old:Config=JSON.parse(readFileSync(file,'utf8'))
        const preserve=(value?:string)=>{
            if(value&&!value.startsWith(prefix)) throw Error('ENCRYPTION_UNAVAILABLE')
            return value??''
        }
        for(const [id,p] of Object.entries(disk.providerProfiles)){
            const prev=old.providerProfiles?.[id]
            p.apiKey=preserve(prev?.apiKey??(id===old.provider?old.apiKey:''))
            const origin=prev?.apiKeyOrigin??(id===old.provider?old.apiKeyOrigin:undefined)
            if(origin!==undefined) p.apiKeyOrigin=origin
            if(p.apiKey&&p.baseUrl!==(prev??old).baseUrl) throw Error('ENCRYPTION_UNAVAILABLE')
        }
        disk.apiKey=preserve(old.provider===disk.provider?old.apiKey:disk.providerProfiles[disk.provider]?.apiKey)
        const origin=disk.providerProfiles[disk.provider]?.apiKeyOrigin
        if(origin!==undefined) disk.apiKeyOrigin=origin
        for(const k of ['http','ws'] as const){
            const token=preserve(old.qq?.[`${k}Token`])
            if(token&&disk.qq[`${k}Url`]!==old.qq[`${k}Url`]) throw Error('ENCRYPTION_UNAVAILABLE')
            disk.qq[`${k}Token`]=token
        }
    }
    mkdirSync(dir,{recursive:true})
    const tmp=join(dir,randomUUID()+'.tmp')
    try{
        writeFileSync(tmp,JSON.stringify(disk,null,2),{mode:0o600,flag:'wx',flush:true})
        renameSync(tmp,join(dir,'config.json'))
    }finally{rmSync(tmp,{force:true})}
}
function publicProfile({apiKey,apiKeyOrigin,...fields}:Profile){
    return {...fields,hasApiKey:!!apiKey,apiKeyTail:apiKey?'••••'+(apiKey.length>4?apiKey.slice(-4):''):''}
}
export function masked({recoveryId,apiKey,apiKeyOrigin,providerProfiles,qq:{httpToken,wsToken,...qq},...config}:Config){
    const slots=Object.fromEntries(Object.entries(providerProfiles).map(([id,p])=>[id,publicProfile(p)]))
    return {...config,providerProfiles:slots,qq:{...qq,hasHttpToken:!!httpToken,hasWsToken:!!wsToken},hasApiKey:!!apiKey,apiKeyTail:apiKey?'••••'+(apiKey.length>4?apiKey.slice(-4):''):''}
}
