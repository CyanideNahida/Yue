import type {Row} from '../../domain/types.js'
import {plain} from '../../domain/safe-text.js'
import {safe} from '../../compression/guard.js'
import {ReadFailure} from '../../net/safe-fetch.js'

export const categories=['activeTopic','pendingThought','memberImpression'] as const
type Category=typeof categories[number]
export interface Thought {
    category:Category;text:string;updatedAt:number;expiresAt:number
    target?:string;motivation?:string;pendingQuestion?:string;participants?:string[]
}
const hour=3600000
const ttl:Record<Category,number>={activeTopic:24*hour,pendingThought:2*hour,memberImpression:30*24*hour}
const noun:Record<Category,string>={activeTopic:'正在聊',pendingThought:'还想说',memberImpression:'相处印象'}
function field(value:unknown,n:number){
    const text=plain(value,n)
    if(!safe(text)||/^\[CQ:|会话令牌|private_diary|私人日记|^(__proto__|prototype|constructor)$/i.test(text)) throw new ReadFailure('请只保留简短、安全的对话线索')
    return text
}
export function updateThoughts(list:Thought[],operation:string,args:Row,now:number){
    const category=args.category as Category|undefined
    if(category!==undefined&&!categories.includes(category)) throw new ReadFailure('未知的轻记忆类别')
    const entries=list.filter(t=>t.expiresAt>now)
    const matches=(t:Thought)=>!category||t.category===category
    if(operation==='query') return {entries,result:entries.filter(matches)}
    if(operation==='clear') return {entries:entries.filter(t=>!matches(t)),result:{ok:true,removed:entries.filter(matches).length}}
    if(!category) throw new ReadFailure('需要指定轻记忆类别')
    const extra=args.extra??{}
    if(!extra||typeof extra!=='object'||Array.isArray(extra)) throw new ReadFailure('无效的附加信息')
    const target=category==='memberImpression'?field(args.target??extra.target,40):undefined
    if(operation==='remove'){
        const text=target?undefined:field(args.content,200)
        const remove=(t:Thought)=>matches(t)&&(target?t.target===target:t.text===text)
        return {entries:entries.filter(t=>!remove(t)),result:{ok:true,removed:entries.filter(remove).length}}
    }
    if(operation!=='append') throw new ReadFailure('未知的记忆操作')
    const text=field(args.content,200)
    const duration=args.expiresAtMs??extra.expiresAtMs??ttl[category]
    if(!Number.isSafeInteger(duration)||duration<=0) throw new ReadFailure('请用正整数毫秒指定保留时间')
    const entry:Thought={category,text,updatedAt:now,expiresAt:now+Math.min(duration,category==='pendingThought'?24*hour:ttl[category])}
    if(target) entry.target=target
    if(extra.pendingQuestion) entry.pendingQuestion=field(extra.pendingQuestion,150)
    if(extra.motivation) entry.motivation=field(extra.motivation,50)
    if(Array.isArray(extra.participants)) entry.participants=extra.participants.slice(0,10).map((v:unknown)=>field(v,40))
    const rest=entries.filter(t=>!matches(t))
    const same=entries.filter(t=>matches(t)&&(t.text!==text||t.target!==target)).slice(-19)
    return {entries:[...rest,...same,entry],result:{ok:true,category,expiresAt:entry.expiresAt}}
}
export function describeThoughts(list:Thought[]){
    return categories.flatMap(k=>list.filter(t=>t.category===k).slice(-3).map(t=>
        noun[k]+' · '+(t.target?t.target+'，':'')+t.text+(t.pendingQuestion?'　还没聊完的是'+t.pendingQuestion:'')))
}
