import type {LiveActivity as Signal} from '../api.js'
import type {Trace} from '../../adapters/snowluma/live.js'

const legacy=new WeakMap<Signal,string>()
export function signalKey(e:Signal){
    if(e.round?.id) return 'r:'+e.round.id
    if(e.id) return 'a:'+e.id
    if(!legacy.has(e)) legacy.set(e,crypto.randomUUID())
    return 'a:'+legacy.get(e)
}
export function applySignal(list:Signal[],e:Signal){
    const index=list.findIndex(x=>signalKey(x)===signalKey(e))
    if(e.kind==='removed') return list.filter(x=>x.id!==e.id)
    if(index>=0) return list.with(index,e)
    const next=[...list,e]
    if(next.length>100) next.splice(Math.max(0,next.findIndex(x=>!['round','waiting'].includes(x.kind))),1)
    return next
}
export function reconcile(list:Signal[],revision:number,buffer:Signal[]){
    return buffer.filter(e=>e.revision>revision&&e.kind!=='chat-update').reduce(applySignal,list)
}
type TimelineRow={key:string;event?:Signal;control?:'archive'|'silent'|'compact'|'more';title?:string;badge?:string;info?:string;open?:boolean;page?:string;limit?:number}
const dayMs=86400000
const beijingDay=(at:number)=>new Date(at+28800000).toISOString().slice(0,10)
const clock=(at:number)=>new Date(at+28800000).toISOString().slice(11,19)
export function timeline(list:Signal[],now:number,detailed:boolean,expanded:Map<string,boolean>,pages:Map<string,number>){
    const recent:Signal[]=[],days=new Map<string,Signal[]>(),rows:TimelineRow[]=[]
    const running=(e:Signal)=>e.kind==='waiting'||e.kind==='round'&&e.round?.finishedAt==null&&!e.round?.metrics
    for(const e of list.toSorted((a,b)=>b.at-a.at)){
        if(now-e.at<=dayMs||running(e)) recent.push(e)
        else{
            const date=beijingDay(e.at)
            if(!days.has(date)) days.set(date,[])
            days.get(date)!.push(e)
        }
    }
    const silent=(e:Signal)=>!detailed&&e.kind==='check'&&/冷却中|本次未打扰|刚聊过|晚安后不打扰|为稍后留一次机会|今日已满|会话忙/.test(e.label)
    function more(page:string,n:number,total:number,size=18){
        if(total>n) rows.push({key:'more:'+page,control:'more',page,limit:n+size,
            title:page==='dates'?'显示更早日期':'展开更早 '+Math.min(size,total-n)+' 条'})
    }
    function group(items:Signal[],page:string){
        let completed=0
        const limit=pages.get(page)??18
        let i=0,units=0
        while(i<items.length){
            const e=items[i]!,r=e.round
            const done=r&&(r.finishedAt!=null||!!r.metrics)
            const compact=done&&++completed>2
            const start=i++
            if(silent(e)) while(i<items.length&&silent(items[i]!)) i++
            const bundle=i-start>=2?'silent:'+signalKey(items[i-1]!):''
            const pinned=page==='recent'&&(running(e)||done&&!compact)
            const opened=expanded.get(bundle||'compact:'+signalKey(e))
            if(!pinned&&!opened&&units++>=limit) continue
            if(bundle){
                const key=bundle,open=opened??false
                rows.push({key,control:'silent',open,title:'期间 '+(i-start)+' 次静默检查未打扰 · 最新 '+clock(e.at).slice(0,5)})
                if(open){
                    const count=pages.get(key)??18
                    for(const entry of items.slice(start,Math.min(i,start+count))) rows.push({key:signalKey(entry),event:entry})
                    more(key,count,i-start)
                }
                continue
            }
            if(compact&&page==='recent'){
                const key='compact:'+signalKey(e),open=expanded.get(key)??false
                const seconds=Math.max(0,Math.round(((r.finishedAt??e.at)-(r.startedAt??r.start))/1000))
                const cache=r.cacheHitRate==null?'—':Math.round(r.cacheHitRate*100)+'%'
                rows.push({key,control:'compact',open,title:r.reason,badge:e.label.split(' · ')[0]!,info:seconds+'s · '+cache+' · '+clock(e.at)})
                if(!open) continue
            }
            rows.push({key:signalKey(e),event:e})
        }
        more(page,limit,units)
    }
    group(recent,'recent')
    const count=Math.max(pages.get('dates')??5,[...days.keys()].findLastIndex(date=>expanded.get('day:'+date))+1)
    for(const [date,items] of [...days].slice(0,count)){
        const key='day:'+date,open=expanded.get(key)??false
        rows.push({key,control:'archive',open,title:(date===beijingDay(now-dayMs)?'昨天 · ':'')+date.slice(5),badge:items.length+' 条'})
        if(open) group(items,key)
    }
    more('dates',count,days.size,5)
    return rows
}

export function headerRound(list:Signal[]){
    return list.findLast(e=>e.round?.metrics)??list.findLast(e=>e.kind==='round'||e.kind==='waiting')
}
export function toolGroup(steps:Trace[],index:number){
    const step=steps[index]!,prev=steps[index-1]
    if(step.label==='思考'||prev&&prev.label!=='思考'&&prev.stepIndex===step.stepIndex) return []
    let end=index+1
    while(end<steps.length&&steps[end]!.stepIndex===step.stepIndex&&steps[end]!.label!=='思考') end++
    return steps.slice(index,end)
}
type Anchor={id:string|undefined;offset:number}
export function scrollAnchor(log:HTMLElement){
    const top=log.getBoundingClientRect().top
    const visible:Anchor[]=[]
    for(const el of log.querySelectorAll<HTMLElement>('[data-bubble-id]')){
        const rect=el.getBoundingClientRect()
        if(rect.bottom>top&&rect.top<top+log.clientHeight) visible.push({id:el.dataset.bubbleId,offset:rect.top-top})
        if(visible.length===5) break
    }
    return visible.length>1?visible:visible[0]
}
export function restoreAnchor(log:HTMLElement,anchor:ReturnType<typeof scrollAnchor>){
    if(!anchor) return
    const elements=Array.from(log.querySelectorAll<HTMLElement>('[data-bubble-id]'))
    for(const candidate of Array.isArray(anchor)?anchor:[anchor]){
        const el=elements.find(e=>e.dataset.bubbleId===candidate.id)
        if(!el) continue
        log.scrollTop+=el.getBoundingClientRect().top-log.getBoundingClientRect().top-candidate.offset
        break
    }
}

export function singleRefresh(refresh:()=>Promise<void>){
    let running:Promise<void>|undefined,trailing=false
    return function request():Promise<void>{
        if(running){trailing=true;return running}
        running=Promise.resolve().then(async()=>{
            try{
                for(;;){
                    try{await refresh()}
                    catch(error){if(!trailing) throw error}
                    if(!trailing) return
                    trailing=false
                }
            }finally{running=undefined}
        })
        return running
    }
}

export class InstallState {
    installPending=false
    shuttingDown=false
    async run(install:()=>Promise<boolean>,resync:()=>Promise<unknown>){
        if(this.installPending||this.shuttingDown) return
        this.installPending=true
        try{this.shuttingDown=await install()}
        finally{
            this.installPending=false
            if(!this.shuttingDown) await resync()
        }
    }
}
export function orderedImages<T>(keys:string[],reserve:()=>T,load:(key:string,slot:T)=>void){
    const slots=keys.map(()=>reserve())
    keys.forEach((key,i)=>load(key,slots[i]!))
}

export function resetTraceNode(el:HTMLDetailsElement,cls:string,active:boolean,opened:boolean){
    el.ontoggle=null
    if(el.dataset.role!==cls){
        el.open=opened
        el.hidden=false
        el.dataset.role=cls
        delete el.querySelector('small')!.dataset.due
    }
    el.className='signal '+cls+(active?' pulse':'')
}

export function foldWaits(steps:Trace[]){
    const out:Trace[]=[]
    const wait=(s:Trace)=>s.label.split(' · ')[0]==='等待新消息'&&(!s.status||s.status==='done')
    for(let i=0;i<steps.length;){
        const first=steps[i++]!
        if(!wait(first)){out.push(first);continue}
        const group=[first]
        while(i<steps.length&&wait(steps[i]!)) group.push(steps[i++]!)
        if(group.length===1){out.push(first);continue}
        const total=group.every(s=>s.durationMs!=null)?Math.round(group.reduce((n,s)=>n+s.durationMs!,0)/1000):undefined
        const time=total===undefined?'':' · 累计 '+(total>=60?Math.floor(total/60)+' 分 ':'')+total%60+' 秒'
        out.push({...first,label:'等待新消息 × '+group.length+time,
            body:group.map((s,j)=>(j+1)+'　'+s.body).join('\n')})
    }
    return out
}

export function memoryBadges(pinned:boolean,core:boolean,cold:boolean){
    return [pinned?'已置顶':'',core?'核心':'',cold?'冷柜':''].filter(Boolean)
}

export function dueLabel(at:number,now=Date.now()){
    const local=(ms:number)=>new Date(ms+8*3600000).toISOString()
    const date=local(at),day=date.slice(0,10)
    return (day===local(now).slice(0,10)?'今天':day===local(now+86400000).slice(0,10)?'明天':day.slice(5))+' · '+date.slice(11,16)
}
