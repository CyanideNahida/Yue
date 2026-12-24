import {sensitive} from '../domain/sensitive.js'

export interface Gate {
    mode:'shadow'|'active'
    ownerExplicitlyEnabled:boolean
    exclusiveLeaseHeld:boolean
    legacyBridgeConfirmedStopped:boolean
    legacyConsoleDetected:boolean
    accountMatches:boolean
    targetAllowed:boolean
}
export function evaluateCanSend(g:Gate){
    const checks=[
        {ok:g.mode==='active',label:'Active 模式',reason:'当前为只读模式'},
        {ok:g.ownerExplicitlyEnabled===true,label:'主人明确启用',reason:'主人尚未授权'},
        {ok:g.exclusiveLeaseHeld===true,label:'持有独占租约',reason:'未取得独占租约'},
        {ok:g.legacyBridgeConfirmedStopped===true,label:'已确认旧桥停止',reason:'请确认已停旧桥'},
        {ok:g.legacyConsoleDetected===false,label:'旧控制台 3100 和配置端口均不可达',reason:'旧控制台可达或尚未检查'},
        {ok:g.accountMatches===true,label:'在线账号匹配',reason:'账号离线或不匹配'},
        {ok:g.targetAllowed===true,label:'目标在白名单',reason:'目标未授权'}
    ]
    const reasons=checks.filter(c=>!c.ok).map(c=>c.reason)
    return {checks,reasons,canSend:!reasons.length}
}
export class SlidingWindow {
    private entries:{at:number,count:number}[]=[]
    constructor(private maxSendPerMinute=8,private maxSendPerHour=60,private now=Date.now){}
    reserve(count=1){
        const at=this.now()
        this.entries=this.entries.filter(e=>at-e.at<3600000)
        const used=(ms:number)=>this.entries.reduce((s,e)=>s+(at-e.at<ms?e.count:0),0)
        if(!Number.isInteger(count)||count<1||count+used(60000)>this.maxSendPerMinute||count+used(3600000)>this.maxSendPerHour) return null
        const entry={at,count}
        this.entries.push(entry)
        return (unused=count)=>{entry.count=Math.max(0,entry.count-Math.max(0,unused))}
    }
}
export const maxMessageChars=500,burstMaxMessages=8
export function safeText(text:string,secrets:string[],group=false,max=maxMessageChars){
    return typeof text==='string'&&!!text.trim()&&Array.from(text).length<=max
        &&!sensitive(text)
        &&!/(?:sk-[\w-]{6,}|bearer\s+\S+|(?:api[_ -]?key|(?:(?:http|ws|access|snowluma)[_ -]?)?token|密码|密钥)["'\s:=：]+\S+)/i.test(text)
        &&!secrets.some(s=>s&&text.includes(s))
        &&!(group&&/私人日记|私密日记|私人记忆|私聊记录|主人(?:的)?(?:隐私|私聊|私人记忆)|private_diary|\b1[3-9]\d{9}\b/i.test(text))
}
