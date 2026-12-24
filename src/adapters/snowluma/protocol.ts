import type {Row} from '../../domain/types.js'
import {computeBurstGaps,type Incoming} from './reserved2.js'
import {burstMaxMessages} from '../../delivery/gate.js'

function decodeArray(value:unknown,type:'string'|'number'){
    if(typeof value!=='string') return value
    const raw=value.trim()
    if(raw.startsWith('[')&&raw.endsWith(']')){
        try{
            const parsed=JSON.parse(raw)
            if(Array.isArray(parsed)&&(type==='number'||parsed.length)&&parsed.every(x=>typeof x===type)) return parsed
        }catch{/* Keep ordinary bracketed text intact. */}
    }
    return value
}
export function gapsFor(parts:string[],a:Row){
    const gaps=decodeArray(a.gaps,'number')
    const mode=a.gapMode??(a.gaps?'explicit':'auto')
    const valid=(v:number)=>Number.isSafeInteger(v)&&v>=0&&v<=10000
    if(mode==='auto') return computeBurstGaps(parts)
    if((mode==='explicit'||mode==='fixed')&&Array.isArray(gaps)&&gaps.length===parts.length-1&&gaps.every(valid)) return gaps.map(g=>Math.max(300,g))
    if(mode==='fixed'&&valid(a.gapMs)) return parts.slice(1).map(()=>Math.max(300,Number(a.gapMs)))
    if(['byLength','length-based'].includes(mode)) return parts.slice(0,-1).map(s=>Math.min(10000,800+20*s.length))
    throw Error('V2-05')
}
export class PreflightError extends Error {
    constructor(readonly reason:string){super('V2-04')}
}
export function validateSession(name:string,args:Row,handle:string,boundOwner=false){
    if(!args||typeof args!=='object'||Array.isArray(args)) throw new PreflightError('INVALID_ARGUMENTS')
    if(!name.startsWith('qq_')) return
    if('token' in args&&args.token!==handle) throw new PreflightError('SESSION_MISMATCH')
    if(!Object.hasOwn(args,'sessionToken')){
        if(boundOwner&&handle) return
        throw new PreflightError('SESSION_MISSING')
    }
    if(args.sessionToken!==handle) throw new PreflightError('SESSION_MISMATCH')
}
export function feedback(parts:string[]){
    const result={
        burstHint:parts.length>=3?'你已经连发了多条，确认是必要的吗？真人很少一口气补完。':undefined,
        spaceWarning:parts.some(s=>/\p{Script=Han}[ \t]+\p{Script=Han}/u.test(s))?'消息内部有中文空格，可用标点或拆成数组多条。':undefined,
        splitWarning:parts.slice(0,-1).some((s,i)=>/[，,、；;:：把被因为但和]$/.test(s)&&/^\p{Script=Han}/u.test(parts[i+1]!))?'断点不自然，不要把同一句话拆成两条。':undefined
    }
    return {...result,hint:result.burstHint,warn:result.spaceWarning,splitWarn:result.splitWarning}
}
export function plan(name:string,a:Row,seen:Incoming[],stickers:()=>Row[],threadId=''){
    const parts:Row[]=[]
    if(name==='qq_send_poke'||name==='qq_poke'){
        const peer=/^qq:private:(\d+)$/.exec(threadId)?.[1]
        const speaker=String(a.userId??peer??seen.at(-1)?.speaker)
        if(peer?speaker!==peer:!/^\d+$/.test(speaker)||!seen.some(m=>m.speaker===speaker)) throw new PreflightError('TARGET_MISMATCH')
        parts.push({poke:true,speaker})
    }else if(name!=='qq_send_sticker'){
        const value=decodeArray(a.messages??a.text??a.message,'string')
        const texts=Array.isArray(value)?value:[value]
        if(!texts.length||texts.length>burstMaxMessages||texts.some(s=>typeof s!=='string'||!s.trim()||Array.from(s).length>500)) throw Error('V2-01')
        const reply=a.replyToMessageId??a.msgId??a.replyTo
        if(reply!==undefined||name==='qq_reply'){
            if(!/^-?[1-9]\d*$/.test(String(reply))||!seen.some(m=>m.msgId===String(reply))) throw new PreflightError('REPLY_NOT_VISIBLE')
        }
        texts.forEach((text,i)=>parts.push(i===0&&reply!==undefined?{text,reply:String(reply)}:{text}))
    }
    if(name==='qq_send_sticker'||a.stickerId){
        const sticker=stickers().find(s=>s.id===(a.stickerId??a.id))
        if(!sticker?.expectedHash) throw Error('V2-04')
        parts.push({stickerId:sticker.id,expectedHash:sticker.expectedHash})
    }
    return parts
}
