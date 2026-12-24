import {resolveScope} from '../domain/policy.js'
import {day,shanghai,timestamp} from '../domain/time.js'
import {rows,type RecallQuery,type YueDatabase} from '../domain/types.js'

const hour=3600000, offset=8*hour
const digits='零一二三四五六七八九'
function numeral(s:string){
    if(/^\d+$/.test(s)) return Number(s)
    if(s==='两') return 2
    if(s.length===1&&s!=='十') return digits.indexOf(s)
    const m=s.match(/^([一二三四五]?)十([一二三四五六七八九]?)$/)
    return m ? (m[1]?digits.indexOf(m[1]):1)*10+digits.indexOf(m[2]!) : NaN
}

const relative=/大后天|后天|今天|今早|今晚|明天|明早|明晚|[0-9零一二两三四五六七八九十百]+天以?后|(?<![上])(?:这|本|下)?(?:周|星期|礼拜)[一二三四五六日天1-7]|下月初|月底/
export function parseRelativeDateWindow(text:string,asOf:number){
    const cue=text.match(relative)?.[0]
    if(!cue) return
    const today=beijingDayStart(timestamp(asOf))
    const d=new Date(today+offset)
    if(cue==='下月初'||cue==='月底'){
        const next=Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1)-offset
        return cue==='月底'?{start:next-3*day,end:next}:{start:next,end:next+5*day}
    }
    let delta=0
    if(cue.startsWith('明')) delta=1
    else if(cue==='后天'||cue==='大后天') delta=cue==='后天'?2:3
    else if(cue.endsWith('后')){
        const n=cue.split('天')[0]!
        delta=numeral(n)
        if(!(delta>=1&&delta<=(/^\d+$/.test(n)?60:30))) return
    }else if(!cue.startsWith('今')){
        const last=cue.slice(-1)
        const target=/[日天]/.test(last)?7:numeral(last)
        delta=target-(d.getUTCDay()||7)
        if(cue.startsWith('下')||(!/^[本这]/.test(cue)&&delta<0)) delta+=7
    }
    const start=today+delta*day
    return {start,end:start+day}
}

export function withoutRelativeDate(text:string){
    return text.replace(relative,' ')
}

export function scheduleWindow(text:string,now:number){
    const win=parseRelativeDateWindow(text,now)
    if(!win) return
    const rest=withoutRelativeDate(text).replace(/[\s，。！？?！、~～]/g,'')
    if(/^(?:呢|呀|啊|怎么安排|有什么事|有什么|要做什么)?$/.test(rest)||
        /安排|日程|计划|约定|预约|提醒|注意|待办|要干嘛|要干什么|要做什么|有事吗|有什么事|要忙什么/.test(rest)) return win
}

const clockPattern=/(凌晨|早上|上午|中午|下午|晚上|傍晚|下班|放学|夜里|[今明]晚)?\s*([\d零一二两三四五六七八九十]+)(?:[:：](\d{1,2})(?!\d)|[点时](半|[\d零一二三四五六七八九十]+分?)?)/
function periodHour(text:string){
    if(/下班|放学|傍晚/.test(text)) return 18
    if(/晚饭|吃完饭|晚上|今晚|明晚|夜里|睡前/.test(text)) return 20
    if(/早上|清晨|明早|今早|上班前/.test(text)) return 8.5
    if(/上午/.test(text)) return 10
    if(/中午|午休|午饭/.test(text)) return 12.5
    if(/下午/.test(text)) return 15
}

function beijingDayStart(at:number){
    return Math.floor((at+offset)/day)*day-offset
}

export function parseDueAt(text:string,asOf:number){
    const date=text.match(/(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})日?/)
    let start:number|undefined
    if(date){
        try {start=shanghai(date[1]+'-'+date[2]!.padStart(2,'0')+'-'+date[3]!.padStart(2,'0'))}
        catch {return}
    }else start=parseRelativeDateWindow(text,asOf)?.start
    if(start===undefined){
        // A bare period refers to today. Do not attach undated history to today.
        const period=periodHour(text)
        if(period===undefined||!/^(早上|清晨|上班前|上午|中午|午休|午饭|下午|下班|放学|傍晚|晚饭|吃完饭|晚上|夜里|睡前)$/.test(text.trim())) return
        start=beijingDayStart(timestamp(asOf))
    }
    const clock=date?text.replace(date[0],' '):text.replace(relative,cue=>cue.endsWith('晚')?'晚上':' ')
    const time=clock.match(clockPattern)
    if(!time) return start+(periodHour(text)??9)*hour
    let h=numeral(time[2]!)
    const min=time[3]??time[4]??'0'
    const m=min==='半'?30:numeral(min.replace('分',''))
    if(!(h>=0&&h<24&&m>=0&&m<60)) return
    if(h<12&&(/下午|晚|下班|放学|夜里/.test(time[1]??'')||time[1]==='中午'&&h<6)) h+=12
    if(h===12&&time[1]==='凌晨') h=0
    return start+h*hour+m*60000
}

export function legacyDefaultDueAt(dueAt:number){
    return beijingDayStart(dueAt)+9*hour
}

export function defaultRemindWindow(dueAt:number,createdAt:number,text?:string){
    const dayStart=beijingDayStart(dueAt)
    const allDay=dueAt===legacyDefaultDueAt(dueAt) && (!text||(!clockPattern.test(withoutRelativeDate(text))&&periodHour(text)===undefined))
    return {remindWindowStart:Math.max(createdAt,dueAt-36*hour),remindWindowEnd:allDay?dayStart+day:dueAt+6*hour}
}

export type ResolutionState='open'|'mentioned'|'done'|'expired'
const eligible=`scope=? AND scope IN (SELECT id FROM scopes WHERE kind!='private_diary')
    AND state='active' AND kind IN ('commitment','event') AND created_at<=?`

export function getUpcomingCommitments(db:YueDatabase,q:Pick<RecallQuery,'principalId'|'threadId'|'asOf'>,
    options:{windowMs?:number;limit?:number}={}){
    const {scope}=resolveScope(db,q),now=timestamp(q.asOf),span=timestamp(options.windowMs??48*hour)
    const limit=Math.min(timestamp(options.limit??2),2)
    return rows(db,`SELECT id,body,kind,due_at AS dueAt,importance FROM memory_cards WHERE ${eligible}
        AND resolution_state='open' AND due_at IS NOT NULL
        AND (valid_from IS NULL OR valid_from<=?) AND (valid_to IS NULL OR valid_to>?)
        AND due_at BETWEEN ? AND ? AND coalesce(remind_window_start,due_at-?)<=?
        AND coalesce(remind_window_end,due_at+?)>=?
        ORDER BY due_at,importance DESC,id LIMIT ?`,scope,now,now,now,now-day,now+span,span,now,6*hour,now,limit)
}

export function markCommitmentState(db:YueDatabase,q:{scope:string;cardId:string;state:Exclude<ResolutionState,'open'>;at:number}){
    return db.prepare(`UPDATE memory_cards SET resolution_state=?,updated_at=? WHERE ${eligible}
        AND id=? AND updated_at<=? AND (resolution_state='open' OR (resolution_state='mentioned' AND ?='done'))`)
        .run(q.state,timestamp(q.at),q.scope,q.at,q.cardId,q.at,q.state).changes
}

export function expireOverdueCommitments(db:YueDatabase,scope:string,now:number){
    return db.prepare(`UPDATE memory_cards SET resolution_state='expired',updated_at=? WHERE ${eligible}
        AND updated_at<=? AND resolution_state='open' AND coalesce(remind_window_end,due_at+?)<?`)
        .run(timestamp(now),scope,now,now,6*hour,now).changes
}

const words=new Intl.Segmenter('zh-CN',{granularity:'word'})
const generic=new Set(('今天 明天 后天 昨天 今晚 明晚 明早 早上 上午 中午 下午 傍晚 晚上 凌晨 周末 下周 本周 时间 时候 一起 一起去 一块 一块去 我们 你们 他们 自己 记得 记住 忘记 不要 别忘 提醒 安排 计划 约定 预约 需要 可以 准备 一下 一会 还有 事情 到时 到时候 这个 那个 什么 已经 之前 之后 现在 早点 出门 回来 过去 注意 下次 以及 记着 别忘了 记得去 帮忙 有空 出发 带上 刚才 感觉 真的 一定 the and for with tomorrow today remember to at on in').split(' '))
function mentionTerms(text:string){
    const terms=new Set<string>()
    const normalized=text.normalize('NFKC').toLowerCase().replace(new RegExp(relative,'g'),' ')
    for(const {segment,isWordLike} of words.segment(normalized)){
        if(isWordLike&&segment.length>=2&&!generic.has(segment)&&!/[0-9]/.test(segment)&&
            !/^[零一二两三四五六七八九十点时分半]+$/.test(segment)) terms.add(segment)
    }
    return terms
}

export function mentionedCommitmentIds(text:string,items:{id:string;body:string}[]):string[]{
    if(!items.length) return []
    const said=mentionTerms(text)
    // A shared person or place alone cannot identify which appointment was discussed.
    const terms=items.map(item=>mentionTerms(item.body))
    return items.filter((_,i)=>[...terms[i]!].some(term=>said.has(term)&&
        !terms.some((other,j)=>i!==j&&other.has(term)))).map(item=>item.id)
}
