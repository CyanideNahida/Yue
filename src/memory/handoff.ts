import {dateOf,normalizeTime,safe} from '../compression/guard.js'
import {forbidden} from '../domain/rules.js'
import {clip} from '../domain/safe-text.js'
import {day,shanghai} from '../domain/time.js'
import type {Row} from '../domain/types.js'
import {parseDueAt,parseRelativeDateWindow} from './prospective.js'

export const handoffPrompt='用第一人称「我」写我和「他」的事，像写给自己的睡前随笔，温暖、具体，保留原话里的细节和我的感受，不虚构，不用「她提到」「用户表示」等旁观口吻。避开四个禁字（U+8BA4、U+8BB0、U+6321、U+5B88）。交接分三栏，每项一行：【长期默契】称呼、习惯、偏好与边界（280字）；【共同余温】最近一起经历的片段和心情（280字）；【待续约定】只列尚未到期的计划，每条以北京时间 YYYY-MM-DD 开头，保留具体时刻，无则留空（240字）。以原话发生时间推算日期。'

const headings={longTerm:'【长期默契】',afterglow:'【共同余温】',commitments:'【待续约定】'}
type Slot=keyof typeof headings
export type Handoff=Record<Slot,string>
const marker=/(【长期默契】|【共同余温】|【待续约定】|近况\s*[:：]|(?:当前)?未完成约定)/g
const promise=/^(?:[-•]\s*)?(?:我答应|我承诺|我说好|我们约好|约好|待续约定)/
const lines=(text:string)=>text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
const items=(text:string)=>lines(text.replace(/[；;]/g,'\n'))

export function parseHandoff(raw:string):Handoff{
    const slots:Handoff={longTerm:'',afterglow:'',commitments:''}
    let section:Slot='afterglow',explicit=false
    for(const [i,part] of raw.split(marker).entries()){
        if(i%2){
            explicit=part.startsWith('【')
            section=part===headings.longTerm?'longTerm':part===headings.commitments||part.endsWith('未完成约定')?'commitments':'afterglow'
            continue
        }
        const separator=!explicit&&section==='commitments'?/^\s*(?:[:：]|是)\s*/:/^\s*[:：]\s*/
        for(const line of lines(i?part.replace(separator,''):part)){
            const key=!explicit&&promise.test(line)?'commitments':section
            for(const value of key==='commitments'?items(line):[line])
                slots[key]+=(slots[key]?'\n':'')+value
        }
    }
    return slots
}

function clean(text:string){
    if(!safe(text)) return ''
    const value=text.replace(/^记得/,'别忘了')
    return forbidden(value,[])?'':value
}
function bounded(values:string[],limit:number){
    let result=''
    for(const value of new Set(values.map(clean).filter(Boolean))){
        if(!result) result=clip(value,limit)
        else if(result.length+1+value.length<=limit) result+='\n'+value
    }
    return result
}
export function formatHandoff(slots:Partial<Handoff>){
    const long=bounded(lines(slots.longTerm??''),280)
    const warm=bounded(lines(slots.afterglow??''),280)
    const plans=bounded(items(slots.commitments??''),240)
    if(!long&&!warm&&!plans) return ''
    return [headings.longTerm,long,headings.afterglow,warm,headings.commitments,plans].filter(Boolean).join('\n')
}

export function anchorHandoffTime(text:string,at:number){
    const expanded=text.replace(/明早上?/g,'明天 早上').replace(/今晚上?/g,'今天 晚上').replace(/明晚上?/g,'明天 晚上')
    return normalizeTime(expanded,at)
}
function field(value:unknown){
    if(typeof value==='string') return value
    return Array.isArray(value)&&value.every(v=>typeof v==='string')?value.join('\n'):''
}

function collectSlots(raw:string|Row,additions:readonly string[]):Handoff{
    const slots=typeof raw==='string'?parseHandoff(raw):{
        longTerm:field(raw.longTerm??raw.默契??raw.长期默契),
        afterglow:field(raw.afterglow??raw.余温??raw.共同余温),
        commitments:field(raw.commitments??raw.约定??raw.待续约定)
    }
    // Review lines have their own headings. Never inherit the last slot of the summary.
    for(const addition of additions){
        const extra=parseHandoff(addition)
        for(const key of Object.keys(headings) as Slot[]) if(extra[key]) slots[key]+='\n'+extra[key]
    }
    return slots
}

export function normalizeHandoff(raw:string|Row,asOf:number,additions:readonly string[]=[]):string{
    const slots=collectSlots(raw,additions)
    slots.afterglow=anchorHandoffTime(slots.afterglow,asOf)
    slots.commitments=items(slots.commitments).map(line=>{
        const value=anchorHandoffTime(line,asOf)
        if(/\d{4}-\d\d-\d\d/.test(value)) return value
        return value.replace(/周[一二三四五六日天]/,cue=>dateOf(parseRelativeDateWindow(cue,asOf)!.start))
    }).join('\n')
    if(typeof raw==='string'&&!raw.match(marker)&&!slots.longTerm&&!slots.commitments&&!additions.some(s=>s.match(marker)))
        return bounded(lines(slots.afterglow),280)
    return formatHandoff(slots)
}

// Keep the legacy normalizer's plain-text contract for readers. Every new
// revision goes through the structured writer, including its fallback.
export function structuredHandoff(raw:string|Row,asOf:number,opts?:{fallback?:string;additions?:readonly string[]}):string{
    function prepare(slots:Handoff){
        for(const key of Object.keys(headings) as Slot[]){
            const split=key==='commitments'?items:lines
            slots[key]=split(slots[key]).filter(safe).map(line=>{
                const sanitized=line.replace(/^记得/,'别忘了').replace(/[认记挡守]/g,'')
                if(key==='longTerm') return sanitized
                const value=anchorHandoffTime(sanitized,asOf)
                // A weekday in a recollection is in the past week. In a plan
                // it is the next occurrence. Leave recurring habits intact.
                return value.replace(/(?<!每)周[一二三四五六日天]/g,cue=>{
                    const start=parseRelativeDateWindow(cue,asOf)!.start
                    return dateOf(key==='afterglow'&&start>asOf?start-7*day:start)
                })
            }).filter(safe).join('\n')
        }
        return slots
    }
    const slots=prepare(collectSlots(raw,opts?.additions??[]))
    if(opts?.fallback&&!slots.longTerm){
        const previous=prepare(parseHandoff(opts.fallback))
        if(!slots.afterglow&&!slots.commitments) return formatHandoff(previous)
        slots.longTerm=previous.longTerm
    }
    return formatHandoff(slots)
}

const datePattern=/\d{4}-\d\d-\d\d/
export function rolloverHandoff(handoff:string,asOf:number,resolvedBodies:ReadonlySet<string>=new Set()){
    const today=dateOf(asOf)
    if(!handoff.trim()||asOf<shanghai(today,'23:20')) return {handoff,changed:false}
    const legacy=!Object.values(headings).some(heading=>handoff.includes(heading))
    const slots=parseHandoff(legacy?structuredHandoff(handoff,asOf):handoff)
    const pending:string[]=[],elapsed:string[]=[]
    const plans=items(slots.commitments)
    for(const line of plans){
        const date=line.match(datePattern)?.[0]
        const due=date?parseDueAt(line,asOf):undefined
        const body=line.replace(datePattern,'').trim()
        const action=body.replace(/^(?:凌晨|早上|上午|中午|下午|傍晚|晚上|夜里)\s*/,'')
        const resolved=resolvedBodies.has(line)||resolvedBodies.has(body)||resolvedBodies.has(action)
            ||!!date&&resolvedBodies.has(date+' '+action)
        if(!resolved&&!(date&&due!==undefined&&due<=asOf)){
            pending.push(line)
            continue
        }
        if(!/叫.*起床|叫醒|提醒|闹钟|叫早/.test(body))
            elapsed.push((date??today)+' '+body)
    }
    if(!legacy&&plans.length===pending.length) return {handoff,changed:false}
    const warm=[...elapsed,...lines(slots.afterglow)]
    const stamp=(s:string)=>s.match(datePattern)?.[0]??''
    warm.sort((a,b)=>stamp(b).localeCompare(stamp(a)))
    slots.afterglow=warm.join('\n')
    slots.commitments=pending.join('\n')
    // An empty string would let QQ wake prompts fall back to the old global handoff.
    return {handoff:formatHandoff(slots)||Object.values(headings).join('\n'),changed:true}
}
