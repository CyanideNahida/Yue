import {dueLabel,foldWaits,memoryBadges,timeline,singleRefresh,resetTraceNode,InstallState,orderedImages,applySignal,headerRound,reconcile,restoreAnchor,scrollAnchor,signalKey,toolGroup} from './live-state.js'
import {ipcMessage} from '../errors.js'
import {backgroundLoader} from './background.js'
import {efforts,providers} from '../../gateway/providers.js'
import type {CardState} from '../service.js'
import type {Config,Slot} from '../config.js'

import {decorate,icon} from './icons.js'
const y=window.yue
decorate()
const $=(id:string)=>document.getElementById(id)!
const field=(id:string)=>$(id) as HTMLInputElement
const put=(id:string,value:unknown)=>$(id).textContent=String(value)
const number=(value:number|null|undefined)=>value==null?'—':value.toLocaleString()
const rate=(v:number|null)=>v==null?'未知':Math.round(100*v)+'%'
function add(parent:HTMLElement,tag:string,text='',cls=''){
    const el=document.createElement(tag)
    el.className=cls
    el.textContent=text
    parent.append(el)
    return el
}
let timer=0
function toast(text:string){
    put('toast',text)
    $('toast').hidden=false
    clearTimeout(timer)
    timer=window.setTimeout(()=>$('toast').hidden=true,4000)
}
const installState=new InstallState()
function handle(e:unknown){
    const message=ipcMessage(e)
    if(message) toast(message)
}
function click(id:string,fn:()=>unknown){
    $(id).onclick=async()=>{
        const button=field(id)
        button.disabled=true
        try{await fn()}catch(e){handle(e)}
        finally{button.disabled=false}
    }
}
const rootStyle=document.documentElement.style
function portrait(el:HTMLElement){
    const img=add(el,'img') as HTMLImageElement
    img.alt=''
    img.src=faces[el.classList.contains('avatar')?'avatar-yue':'avatar-user']
}
const faces={'avatar-yue':'../../../../assets/icon.png','avatar-user':'../../../../assets/icon.png'}
const showBackground=backgroundLoader(url=>{
    if(url) rootStyle.setProperty('--chat-bg','url("'+url+'")')
    else rootStyle.removeProperty('--chat-bg')
    if(url&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
        const layer=$('log').parentElement!
        for(const pseudoElement of ['::before','::after'])
            layer.animate([{opacity:0},{}],{pseudoElement,duration:200,easing:'ease-out'})
    }
    $('log').classList.toggle('hasBg',!!url)
},()=>toast('背景图片解码失败，已保留当前背景'))
async function displayMedia(slot:Slot,url:string|null){
    if(slot!=='chat-bg'){
        faces[slot]=url??'../../../../assets/icon.png'
        document.querySelectorAll<HTMLImageElement>(slot==='avatar-yue'?'.avatar img':'.myFace img').forEach(img=>img.src=faces[slot])
        return
    }
    await showBackground(url)
}
async function pickMedia(slot:Slot){
    const url=await y.pickCustomMedia(slot)
    if(url) displayMedia(slot,url)
}
async function clearMedia(slot:Slot){
    await y.clearCustomMedia(slot)
    displayMedia(slot,null)
}
click('editYue',()=>pickMedia('avatar-yue'))
click('pickYue',()=>pickMedia('avatar-yue'))
click('pickUser',()=>pickMedia('avatar-user'))
click('clearYue',()=>clearMedia('avatar-yue'))
click('clearUser',()=>clearMedia('avatar-user'))
click('backgroundToggle',()=>{
    const tools=$('backgroundTools'),follow=following()
    tools.hidden=!tools.hidden
    $('backgroundToggle').setAttribute('aria-expanded',String(!tools.hidden))
    if(follow) bottom()
})
function previewSlider(name:string,value:number){
    const strength=name==='chatBgOpacity',position=name==='chatBgPosition'
    rootStyle.setProperty(position?'--focus-y':strength?'--bg-strength':'--bg-blur',value+(position?'%':strength?'':'px'))
    for(const input of document.querySelectorAll<HTMLInputElement>('.bgSliders input')){
        if(input.name!==name) continue
        input.value=String(value)
        input.style.setProperty('--value',100*(value-Number(input.min))/(Number(input.max)-Number(input.min))+'%')
        input.previousElementSibling!.textContent=position?value+'%':strength?Math.round(value*100)+'%':value+' px'
    }
}
function fitBackground(mode:Config['chatBgFit']){
    const follow=following()
    document.documentElement.dataset.fit=mode
    for(const btn of document.querySelectorAll<HTMLButtonElement>('.fit button[data-fit]')) btn.setAttribute('aria-pressed',String(btn.dataset.fit===mode))
    for(const label of document.querySelectorAll<HTMLElement>('.bgSliders .position')) label.hidden=mode!=='cover'
    if(follow) bottom()
}
for(const id of ['backgroundTools','backgroundSettings']){
    const panel=$(id)
    panel.append(($('backgroundTemplate') as HTMLTemplateElement).content.cloneNode(true))
    for(const btn of panel.querySelectorAll<HTMLButtonElement>('.fit button')) btn.onclick=()=>{
        const chatBgFit=btn.dataset.fit as Config['chatBgFit']
        fitBackground(chatBgFit)
        void y.updateSettings({chatBgFit}).catch(handle)
    }
    for(const action of ['pickBg','clearBg']){
        panel.querySelector('button.'+action)!.id=id+action
        click(id+action,()=>action==='pickBg'?pickMedia('chat-bg'):clearMedia('chat-bg'))
    }
    for(const input of panel.querySelectorAll('input')){
        input.oninput=()=>previewSlider(input.name,input.valueAsNumber)
        input.onchange=()=>{void y.updateSettings({[input.name]:input.valueAsNumber}).catch(handle)}
    }
}
function markTheme(theme:Config['theme']){
    document.documentElement.dataset.theme=theme
    for(const b of document.querySelectorAll<HTMLButtonElement>('[data-theme-id]')){
        b.setAttribute('aria-pressed',String(b.dataset.themeId===theme))
    }
}
let themeSeq=0
for(const b of document.querySelectorAll<HTMLButtonElement>('[data-theme-id]')){
    b.onclick=async()=>{
        const theme=b.dataset.themeId as Config['theme']
        if(document.documentElement.dataset.theme===theme) return
        const seq=++themeSeq
        markTheme(theme)
        try{
            const saved=await y.updateSettings({theme})
            if(seq===themeSeq) markTheme(saved.theme)
        }catch(e){
            if(seq!==themeSeq) return
            const restored=await y.getSettings()
            if(seq!==themeSeq) return
            markTheme(restored.theme)
            handle(e)
        }
    }
}
field('webSearch').onchange=async()=>{
    const box=field('webSearch')
    box.disabled=true
    try{box.checked=(await y.updateSettings({webSearchEnabled:box.checked})).webSearchEnabled}
    catch(e){box.checked=!box.checked;handle(e)}
    finally{box.disabled=false}
}
function pressed(parent:HTMLElement,el:HTMLElement){
    for(const b of parent.querySelectorAll('button')) b.setAttribute('aria-pressed',String(b===el))
}
function context(c:Awaited<ReturnType<typeof y.inspectBrain>>|Awaited<ReturnType<typeof y.getHistory>>['context']){
    const bar=$('progress') as HTMLProgressElement
    bar.max=c.budget.soft
    bar.value=c.tokens
    put('fill',Math.round(100*c.tokens/c.budget.soft)+'%')
    bar.title=number(c.tokens)+' / '+number(c.budget.soft)+' Token'
}
const captions={calls:'次数',hit:'缓存命中',miss:'新读取',unknown:'未上报输入',output:'回复输出',reasoning:'思考用量'}
const keys=['calls','hit','miss','unknown','output','reasoning'] as const
async function usage(){
    const u=await y.getUsage()
    put('cacheHealth','缓存健康 · '+u.health.message)
    put('cacheState','缓存命中 '+rate(u.cacheHitRate))
    $('cacheState').classList.toggle('idle',u.cacheHitRate===null)
    $('metrics').replaceChildren()
    const data=[
        ['chat','对话请求',number(u.byPurpose.chat?.calls??0)],['pulse','缓存命中率',rate(u.cacheHitRate)],
        ['send','回复输出',number(u.output)],['wallet','估算花费（元）',u.knownCostCny==null?'—':'¥'+u.knownCostCny.toFixed(6)],
        ['cache','缓存命中',number(u.hit)],['incoming','新读取',number(u.miss)],
        ['layers','未上报输入',number(u.unknown)],['spark','思考用量',number(u.reasoning)]
    ] as const
    for(const [glyph,label,value] of data){
        const metric=add($('metrics'),'div','','metric')
        add(metric,'span',label).prepend(icon(glyph))
        add(metric,'strong',value)
        if(glyph==='wallet'&&u.unpriced) add(metric,'small','另有 '+number(u.unpriced)+' 次免费/未定价调用未计入')
    }
    const segments=[['缓存命中',u.hit],['新读取',u.miss],['缓存情况未知',u.unknown]] as const
    const total=segments.reduce((sum,[,n])=>sum+(n??0),0)
    put('inputTotal',number(total)+' Token')
    $('shareBar').replaceChildren()
    $('legend').replaceChildren()
    for(const [label,n] of segments){
        const share=total?(n??0)/total:0
        add($('shareBar'),'div').style.flexGrow=String(share)
        add(add($('legend'),'span',label),'b',total?rate(share):'—')
    }
    const table=$('table')
    table.replaceChildren()
    const tr=add(table,'tr')
    for(const k of ['用途',...keys.map(k=>captions[k]),'命中率']) add(tr,'th',k)
    for(const purpose of new Set(['chat','compression','reflection',...Object.keys(u.byPurpose)])){
        const item=u.byPurpose[purpose],row=add(table,'tr')
        add(row,'td',new Map([['chat','对话'],['compression','整理记忆'],['reflection','今日小结'],['verification','验证']]).get(purpose)??'其他')
        for(const k of keys) add(row,'td',number(item?.[k]))
        add(row,'td',rate(item?.cacheHitRate??null))
    }
}
const log=$('log'),events=$('events')
function bottom(){log.scrollTop=log.scrollHeight;$('newer').hidden=true}
click('newer',bottom)
const following=()=>log.scrollHeight-log.scrollTop-log.clientHeight<=48
log.onscroll=()=>{if(following()) $('newer').hidden=true}
const dateKey=(at:number)=>new Date(at).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})
const timeOf=(at:number,seconds=false)=>new Date(at).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',...(seconds?{second:'2-digit' as const}:{})})
type Live=Awaited<ReturnType<typeof y.getQqLive>>
const previewUrls=new Map<HTMLElement,string[]>()
let pinToBottom=true,anchor:ReturnType<typeof scrollAnchor>
log.style.overflowAnchor='none'
function settleImage(){
    if(pinToBottom) bottom()
    else restoreAnchor(log,anchor)
}
log.onwheel=()=>{pinToBottom=false}
log.addEventListener('scroll',()=>{pinToBottom=following();anchor=pinToBottom?undefined:scrollAnchor(log)})
function conversation(messages:Live['messages']){
    const follow=following(),top=log.scrollTop,body=document.createDocumentFragment()
    anchor=follow?undefined:scrollAnchor(log)
    if(!messages.length){
        const empty=document.createElement('div')
        empty.className='empty'
        empty.append(icon('navy'))
        add(empty,'h2','等你的第一条 QQ 消息')
        add(empty,'span','连上 QQ 后，你们的私聊会出现在这里。')
        body.append(empty)
    }
    pinToBottom=follow
    const bubbles=new Map(Array.from(log.querySelectorAll<HTMLElement>('.bubble'),el=>[el.dataset.identity,el]))
    const occurrence=new Map<string,number>()
    let lastDay=''
    for(let i=0;i<messages.length;){
        const first=messages[i]!,day=dateKey(first.at)
        if(day!==lastDay){
            const stamp=document.createElement('time')
            stamp.className='date'
            stamp.textContent=day===dateKey(Date.now())?'今天':day
            body.append(stamp)
            lastDay=day
        }
        const group=document.createElement('div')
        group.className='group '+first.role
        portrait(add(group,'span','','mini '+(first.role==='assistant'?'avatar':'myFace')))
        const stack=add(group,'div','','stack')
        do{
            const current=messages[i++]!
            const signature=JSON.stringify(current)
            const count=occurrence.get(signature)??0
            occurrence.set(signature,count+1)
            const identity=count+'-'+signature
            const saved=bubbles.get(identity)
            if(saved&&!saved.dataset.failed){stack.append(saved);continue}
            const bubble=add(stack,'div',current.image?'':current.text,'bubble')
            bubble.dataset.bubbleId=current.id
            bubble.dataset.identity=identity
            function showImage(src:string,alt:string,img=new Image()){
                img.alt=img.title=alt
                img.onload=()=>{if(img.isConnected) settleImage()}
                img.onerror=()=>{bubble.dataset.failed='1';img.replaceWith('['+alt+']');if(bubble.isConnected) settleImage()}
                img.src=src
                if(!img.parentNode) bubble.append(img)
            }
            if(current.image){
                bubble.classList.add('sticker')
                showImage(current.image,current.imageAlt??'表情')
            }
            orderedImages(current.cached??[],()=>{
                const slot=new Image()
                bubble.append(slot)
                return slot
            },(sha,slot)=>{
                void y.cachedImage(sha).then(img=>{
                    if(!bubble.isConnected) return
                    if(!img){slot.remove();bubble.dataset.failed="1";settleImage();return}
                    const url=URL.createObjectURL(new Blob([new Uint8Array(img.data)],{type:img.mime}))
                    previewUrls.set(bubble,[...previewUrls.get(bubble)??[],url])
                    showImage(url,'收到的图片',slot)
                }).catch(e=>{slot.remove();bubble.dataset.failed='1';settleImage();handle(e)})
            })
            if(current.quote){
                const summary=document.createElement('small')
                summary.textContent=current.quote
                summary.style.display='block'
                bubble.prepend(summary)
            }else if(current.reply) bubble.prepend(icon('chat'))
        }while(i<messages.length&&messages[i]!.role===first.role&&dateKey(messages[i]!.at)===day&&messages[i]!.at-messages[i-1]!.at<180000)
        const stamp=add(stack,'small',timeOf(messages[i-1]!.at))
        if(first.role==='assistant') stamp.append(icon('done'),'已送达')
        body.append(group)
    }
    log.replaceChildren(body)
    for(const [bubble,urls] of previewUrls) if(!bubble.isConnected){
        for(const url of urls) URL.revokeObjectURL(url)
        previewUrls.delete(bubble)
    }
    if(follow) bottom()
    else{log.scrollTop=top;restoreAnchor(log,anchor);$('newer').hidden=false}
}
function details(parent:HTMLElement,key:string,cls:string,opened:boolean){
    const el=add(parent,'details','',cls) as HTMLDetailsElement
    el.dataset.at=key
    el.open=opened
    const summary=add(el,'summary')
    summary.append(icon('right'))
    return {el,summary}
}
type Signal=Live['activities'][number]

let level:Config['traceLevel']='standard',signals:Signal[]=[]
function displayActivity(traceLevel:Config['traceLevel'],showActivity:boolean){
    $('toggleActivity').setAttribute('aria-expanded',String(showActivity))
    $('activity').parentElement!.classList.toggle('chatOnly',!showActivity)
    $('activity').toggleAttribute('inert',!showActivity)
    $('activity').dataset.level=traceLevel
    for(const b of $('levels').querySelectorAll('button')) b.setAttribute('aria-pressed',String(b.dataset.level===traceLevel))
    if(level!==traceLevel){
        level=traceLevel
        events.replaceChildren()
        renderActivity(signals)
    }
}
click('toggleActivity',async()=>{
    const saved=await y.updateSettings({showActivity:$('toggleActivity').getAttribute('aria-expanded')!=='true'})
    displayActivity(saved.traceLevel,saved.showActivity)
})
for(const b of $('levels').querySelectorAll('button')){
    b.onclick=()=>void y.updateSettings({traceLevel:b.dataset.level as Config['traceLevel']})
        .then(s=>displayActivity(s.traceLevel,s.showActivity)).catch(handle)
}
function setText(el:Element,value:string){
    if(el.textContent!==value) el.textContent=value
}
function countdown(){
    for(const el of events.querySelectorAll<HTMLElement>('[data-due]')){
        const remaining=Math.ceil((Number(el.dataset.due)-Date.now())/1000)
        setText(el,remaining>0?'等你继续说 · '+remaining+' 秒':'等待处理')
    }
}
window.setInterval(()=>{if(!$('live').hidden) countdown()},500)
function renderSignal(e:Signal,item:HTMLElement){
    const full=level==='detailed',minimal=level==='minimal'
    const key=signalKey(e),round=e.round
    const role=round?'round':e.kind
    if(item.dataset.role!==role) item.replaceChildren()
    item.dataset.role=role
    item.dataset.key=key
    item.className='event '+(round?'round':e.kind)+(e.kind==='round'&&!round?.metrics?' running':'')
    const head=item.firstElementChild??add(item,'div','','event-head')
    if(!head.children.length){
        add(head as HTMLElement,'strong')
        add(head as HTMLElement,'small')
        add(head as HTMLElement,'time')
    }
    setText(head.children[0]!,round?.reason??e.label)
    setText(head.children[1]!,round?(e.label.startsWith('正在整理记忆')?e.label:e.label.split(' · ')[0]!):'' )
    head.children[1]!.className=e.label.startsWith('已完成')?'good':round?.metrics?'bad':'waiting'
    setText(head.children[2]!,timeOf(round?.receivedAt??round?.startedAt??round?.start??e.at,true))
    if(!round){
        if(!minimal&&e.summary&&!item.querySelector('details')){
            const {el,summary}=details(item,key,'summary',full)
            summary.prepend('历史行动摘要')
            add(el,'p',e.summary)
        }
        return
    }
    head.setAttribute('title',[e.label,round.metrics].filter(Boolean).join(' · '))
    const tree=item.querySelector<HTMLElement>('.tree')??add(item,'div','','tree')
    let group:HTMLDetailsElement|undefined
    let i=0
    function node(label:string,body:string,cls:string,hint='',active=false,opened=false){
        let el=tree.children[i] as HTMLDetailsElement|undefined
        if(!el){
            el=details(tree,key+'-'+i,'',full||opened).el
            const summary=el.querySelector('summary')!
            const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
            svg.setAttribute('aria-hidden','true')
            for(const d of ['M5 0 V34','M5 0 C5 15 12 15 28 15']){
                const path=document.createElementNS(svg.namespaceURI,'path')
                path.setAttribute('d',d)
                svg.append(path)
            }
            summary.prepend(svg)
            const title=add(summary,'b'),preview=add(summary,'span'),badge=add(summary,'small')
            summary.append(title,preview,badge,summary.querySelector('.icon')!)
            add(el,'p')
        }
        i++
        resetTraceNode(el,cls,active,opened||full)
        if(cls==='recall'||cls==='actions'){
            group=el
            el.ontoggle=()=>{
                let next=el.nextElementSibling
                while(next instanceof HTMLDetailsElement&&next.classList.contains('branch')){
                    next.hidden=!el.open
                    next=next.nextElementSibling
                }
            }
        }
        el.hidden=cls.startsWith('branch')&&!!group&&!group.open
        setText(el.querySelector('b')!,label)
        setText(el.querySelector('span')!,(cls==='inbox'?body.replaceAll('\n',' · '):body).slice(0,90))
        const badge=el.querySelector('small')!
        if(!badge.dataset.due) setText(badge,hint)
        setText(el.querySelector('p')!,body)
        return badge
    }
    if(!minimal) renderNodes(round)
    function renderNodes(round:NonNullable<Signal['round']>){
        if(round.incoming) node('来信 · '+(round.incomingCount??1)+' 条',round.incoming,'inbox','',e.kind==='incoming')
        if(round.due){
            const waiting=e.kind==='waiting'
            const badge=node('攒句','合并这段时间内连续收到的消息，避免打断你。','batch',waiting?'':e.kind==='interrupted'?'已停止':'已合并',waiting)
            if(waiting) badge.dataset.due=String(round.due)
            else{delete badge.dataset.due;setText(badge,e.kind==='interrupted'?'已停止':'已合并')}
        }
        if(round.recall){
            const skipped=round.recall.find(m=>m.gate==='query_gate')
            const count=round.recall.filter(m=>m.rank!==undefined).length
            node('记忆召回',skipped?.body??(count?'为什么想起这些':'这轮没有新想起的事'),'recall',count+' 条',e.label==='记忆召回')
            for(const m of round.recall){
                if(m.gate) continue
                const clue=m.terms?.length?'提到「'+m.terms.join('、')+'」':''
                const source=m.matchSource?{body:'正文命中',trigger:'联想词命中',vector:'向量命中',hybrid:'混合命中',entity:'实体关联'}[m.matchSource]:''
                const detail=[m.timeLabel,source,m.via?.startsWith('entity:')?'通过「'+m.via.slice(7)+'」':clue,m.rank!=null?'相关度 '+Math.round(m.rank*100)+' 分':''].filter(Boolean).join(' · ')
                node(m.label,m.omission?m.body+(clue?' · '+clue:''):(detail?detail+'\n':'')+m.body,'branch memory'+(m.omission?' omitted':''))
            }
        }
        const steps=foldWaits(round.steps)
        for(const [index,step] of steps.entries()){
            const thought=step.label==='思考'
            const batch=toolGroup(steps,index)
            if(batch.length===1&&step.label.startsWith('等待新消息')){
                const [label,total]=step.label.split(' · ')
                const state=step.status??'done'
                const hint=state==='done'?(total?.startsWith('累计')?total:step.durationMs==null?'完成':Math.round(step.durationMs/1000)+' 秒'):
                    ({running:'等待中',queued:'待执行',failed:'未完成',skipped:'已跳过',uncertain:'待核对'})[state]
                node(label!,step.body,'operation wait '+state,hint,state==='running')
                continue
            }
            if(batch.length){
                node('工具行动',batch.map(x=>x.label.split(' · ')[0]).join(' → '),'actions',batch.length+' 项')
            }
            const [title,name]=step.label.split(' · ')
            const state=step.status??'done'
            node(title!,thought?step.body:[name,step.body].filter(Boolean).join('\n'),thought?'idea':'branch operation '+state+(title!.startsWith('等待新消息')?' wait':''),
                thought?'':({running:'进行中',done:'完成',failed:'未完成',queued:'待执行',uncertain:'待核对',skipped:step.reason==='BATCH_REJECTED'?'已跳过 · 同批预检失败':'已跳过'})[state],state==='running')
        }
        if(e.kind==='round'&&!round.metrics&&round.draft===undefined&&!round.steps.some(s=>s.status==='running')&&round.final===undefined)
            node('处理中',e.label,'busy','',true)
        if(round.draft!==undefined) node('思考',round.draft,'idea','生成中',true)
    }
    if(round.metrics){
        const receipt=round.delivered===undefined?'回合结束':round.delivered?'送达 '+round.delivered+' 条':'未发送'
        node(receipt+' · 内心独白',(round.final||'没有留下独白')+(minimal?'':'\n'+e.label+' · '+round.metrics),'monologue','',false,minimal)
    }
    while(tree.children.length>i) tree.lastElementChild!.remove()
}
const expandedActivity=new Map<string,boolean>(),activityPages=new Map<string,number>()
function renderActivity(list:Signal[],changed?:Signal){
    const atTop=events.scrollTop<2
    signals=list
    const now=Date.now()
    const grouped:Signal[]=[]
    for(const e of list){
        const prev=grouped.at(-1)
        if(e.kind==='incoming'&&prev?.kind==='incoming'&&e.round?.incoming&&prev.round?.incoming&&e.at-prev.at<=120000&&
            (now-e.at<=86400000&&now-prev.at<=86400000||now-e.at>86400000&&Math.floor((e.at+28800000)/86400000)===Math.floor((prev.at+28800000)/86400000))){
            grouped[grouped.length-1]={...e,round:{...prev.round,incoming:prev.round.incoming+'\n'+e.round.incoming,
                incomingCount:(prev.round.incomingCount??1)+(e.round.incomingCount??1)}}
        }else grouped.push(e)
    }
    const latest=headerRound(list)
    const [cache,speed,wait]=(latest?.round?.metrics??'').split(' · ')
    const {startedAt,finishedAt}=latest?.round??{}
    const seconds=startedAt!=null&&finishedAt!=null?Math.max(0,Math.floor((finishedAt-startedAt)/1000)):undefined
    const elapsed=seconds===undefined?/用时 (?:0 分 )?(.+)/.exec(latest?.label??'')?.[1]:
        (seconds>=60?Math.floor(seconds/60)+' 分 ':'')+seconds%60+' 秒'
    setText($('elapsed'),elapsed??(latest&&['round','waiting'].includes(latest.kind)?'进行中':'—'))
    setText($('roundCache'),cache?.replace(/^缓存命中率 /,'')||'—')
    $('roundCache').parentElement!.title=[speed,wait].filter(Boolean).join(' · ')
    $('elapsed').parentElement!.title=wait??''
    const previous=new Map(Array.from(events.children,e=>[(e as HTMLElement).dataset.key,e as HTMLElement]))
    const top=events.getBoundingClientRect().top
    const visible=atTop?undefined:Array.from(previous.values()).find(el=>el.getBoundingClientRect().bottom>top)
    const offset=visible?.getBoundingClientRect().top??0
    let anchor=events.firstElementChild
    for(const row of timeline(grouped,now,level==='detailed',expandedActivity,activityPages)){
        const {key,event:e}=row,old=previous.get(key)
        const item=old??document.createElement(e?'div':'button')
        if(e){
            if(!old||!changed||changed===e||e.kind==='incoming') renderSignal(e,item)
        }else{
            item.dataset.key=key
            item.className='timeline '+row.control
            if(row.open!==undefined) item.setAttribute('aria-expanded',String(row.open))
            if(!old){
                add(item,'span')
                add(item,'small')
                add(item,'time')
            }
            setText(item.children[0]!,row.title??'')
            setText(item.children[1]!,row.badge??'')
            setText(item.children[2]!,row.info??'')
            item.onclick=()=>{
                if(row.page) activityPages.set(row.page,row.limit!)
                else expandedActivity.set(key,!row.open)
                renderActivity(signals)
            }
        }
        if(item!==anchor) events.insertBefore(item,anchor)
        anchor=item.nextElementSibling
        previous.delete(key)
    }
    for(const el of previous.values()) el.remove()
    if(!list.length) add(events,'p','收到消息后，这里会显示每轮召回、思考和行动。','quiet')
    countdown()
    if(atTop) events.scrollTop=0
    else if(visible?.isConnected) events.scrollTop+=visible.getBoundingClientRect().top-offset
}
function renderQuota(c:import('../api.js').QqContext){
    const format=(n:number)=>n>=10000?Number((n/10000).toFixed(1))+' 万':number(n)
    const stage=c.compaction
    $('quota').classList.toggle('compacting',!!stage?.active)
    $('quota').classList.toggle('near',!stage?.active&&c.fillPercent>75)
    if(stage?.active){
        const action={backup:'备份中',extracting:'提取事实',summarizing:'撰写摘要',reviewing:'复核补漏',committing:'写入中',done:'已完成',failed:'未完成'}[stage.phase]
        const step=stage.step&&stage.totalSteps?' '+stage.step+'/'+stage.totalSteps:''
        put('quotaText','整理记忆'+step+' · '+action)
        $('quotaBar').style.width='100%'
        $('quota').title=stage.label
        return
    }
    put('quotaText','上下文 '+format(c.tokens)+' / '+format(c.soft))
    $('quotaBar').style.width=Math.min(100,c.fillPercent)+'%'
    $('quota').title=[c.fillPercent.toFixed(1)+'%',c.window/1e6+'M 总窗占 '+c.windowPercent.toFixed(2)+'%',
        '未整理 '+c.uncompressedTurns+' 轮','缓存命中 '+rate(c.cacheHitRate),c.autoCompact?'满线自动整理':'自动整理已关闭'].join(' · ')
}
let generation=0,lastMessages='',idle=0,applied=0
let pending:Signal[]|undefined
const live=singleRefresh(async()=>{
    if(installState.shuttingDown) return
    const buffer:Signal[]=[]
    pending=buffer
    const {messages,activities,context,activityRevision,managerGeneration}=await y.getQqLive().finally(()=>{
        if(pending===buffer) pending=undefined
    })
    if(managerGeneration<generation||installState.shuttingDown) return
    if(managerGeneration>generation){generation=managerGeneration;applied=0}
    applied=Math.max(applied,activityRevision)
    renderQuota(context)
    const snapshot=JSON.stringify(messages)
    if(snapshot!==lastMessages||log.querySelector('[data-failed]')){lastMessages=snapshot;conversation(messages)}
    renderActivity(reconcile(activities,activityRevision,buffer.filter(e=>e.managerGeneration===generation)))
})
let frame=0
window.addEventListener('yue-qq-live',event=>{
    if(installState.shuttingDown) return
    const e=(event as CustomEvent<Signal>).detail
    const next=e.managerGeneration??generation
    if(next<generation) return
    if(next>generation){generation=next;applied=0;signals=[];void live().catch(handle)}
    if(e.revision<=applied) return
    applied=e.revision
    clearTimeout(idle)
    idle=window.setTimeout(()=>{if(!$('live').hidden) void live().catch(handle)},500)
    if(e.kind==='chat-update'){
        if(!frame&&!$('live').hidden) frame=requestAnimationFrame(()=>{frame=0;void live().catch(handle)})
        return
    }
    if(!$('map').hidden&&['active','shadow','complete','maintenance'].includes(e.kind)) void showMap().catch(handle)
    pending?.push(e)
    if($('live').hidden) return
    renderActivity(applySignal(signals,e),e)
    if(['active','shadow'].includes(e.kind)) void monitor().catch(handle)
    if(!frame&&(['incoming','waiting','maintenance','retry','complete','interrupted'].includes(e.kind)||e.label.startsWith('已送达'))) frame=requestAnimationFrame(()=>{frame=0;void live().catch(handle)})
})
click('compact',async()=>{
    const r=await y.triggerCompact()
    toast(r.changed?'记忆已整理':'聊天记录还很短，暂时不用整理')
    await refresh()
})
let cardState:CardState|'upcoming'='active'
async function cards(){
    const state=cardState
    const [list,count]=await Promise.all([y.listCards({state}),y.disputedCount()])
    put('disputedCount',count||'')
    if(cardState!==state) return
    put('cards',list.length||state==='upcoming'?'':'暂无卡片')
    if(!list.length&&state==='upcoming'){
        const empty=add($('cards'),'div','','schedule-empty')
        add(empty,'strong','这两天没有待办安排')
        add(empty,'p','玥记住有明确时间的约定后，会在这里显示。')
    }
    for(const c of list){
        const line=add($('cards'),'div','','entry')
        const header=add(line,'div','','memory-head')
        const actions=add(header,'div','','memory-actions')
        const badge=(text:string)=>{
            const pill=add(header,'small',text)
            pill.dataset.badge=text
            if(text==='已置顶') pill.prepend(icon('pin'))
        }
        if(state!=='upcoming'){
            badge(({event:'往事',fact:'日常',commitment:'约定',preference:'偏好',feeling:'心情',other:'主题'} as Record<string,string>)[c.kind]??'记忆卡片')
            memoryBadges(!!c.pinned,c.importanceTier==='core',c.cold).forEach(badge)
            if(c.resolutionState==='done') badge('已完成')
            if(state==='disputed') badge('待确认')
        }
        function action(label:string,run:()=>Promise<void>,message:string){
            const button=add(actions,'button',label) as HTMLButtonElement
            button.onclick=async()=>{
                button.disabled=true
                try{await run();await cards();toast(message)}
                catch{button.disabled=false;toast('这条记忆暂时没能更新，请刷新后再试')}
            }
        }
        if(state==='upcoming'&&c.dueAt!==null){
            add(header,'strong',dueLabel(c.dueAt)).title='北京时间'
            badge('待完成')
            add(line,'div',c.body)
            action('标记完成',()=>y.completeCommitment(c.id),'已标记为完成')
            continue
        }
        if(state==='disputed'){
            line.classList.add('review')
            add(line,'strong','新提炼记忆')
            add(line,'div',c.body)
            if(c.conflictWith){
                add(line,'strong','当前旧记忆')
                add(line,'div',c.conflictWith.body)
            }
            action('采纳这条新记忆',()=>y.resolveDisputedCard(c.id,'adopt'),'已采纳这条新记忆')
            if(c.conflictWith) action('保留旧的',()=>y.resolveDisputedCard(c.id,'keep_old'),'已保留旧记忆')
            else action('暂不采纳',()=>y.resolveDisputedCard(c.id,'dismiss'),'已归档这条记忆')
            continue
        }
        if(c.canUndo) action('撤销这次更新',()=>y.undoSupersedeCard(c.id),'已恢复上一次的记忆')
        const button=add(actions,'button',c.pinned?'取消置顶':'置顶')
        button.onclick=()=>void y.setCardPinned(c.id,!c.pinned).then(cards).catch(handle)
        button.prepend(icon('pin'))
        add(line,'div',c.body)
    }
}
for(const b of $('filter').querySelectorAll('button')) b.onclick=()=>{
    cardState=b.dataset.state as typeof cardState
    pressed($('filter'),b)
    void cards().catch(handle)
}
let searchTimer=0,searchId=0
async function search(){
    const id=++searchId,text=field('query').value.trim()
    const hits=text?await y.searchMemory({text,channel:field('channel').value as 'all'|'qq'|'desktop',mode:field('mode').value==='current'?'current':'historical',limit:8}):[]
    if(id!==searchId) return
    put('hits',text&&!hits.length?'没找到相关记忆':'')
    for(const h of hits){
        const line=add($('hits'),'div','','entry')
        add(line,'small',h.kind==='message'?(h.channel==='qq'?'QQ 私聊原话':'桌面聊天原话'):h.kind==='episode'?'往事':'记忆卡片')
        add(line,'div',h.body)
    }
}
field('query').oninput=field('mode').onchange=field('channel').onchange=()=>{
    clearTimeout(searchTimer)
    searchTimer=window.setTimeout(()=>void search().catch(handle),160)
}
let diaryId=0,privateMode=false
function lock(){
    diaryId++
    put('privacy',privateMode?'已锁定，解锁后仅在本机当前页面显示。':'私人日记仅在本机解锁查看')
    $('unlock').hidden=!privateMode
    $('entries').replaceChildren()
}
function protectDiary(){if(privateMode) lock()}
window.addEventListener('blur',protectDiary)
document.addEventListener('visibilitychange',()=>{if(document.hidden) protectDiary()})
function diaryMode(priv:boolean){
    privateMode=priv
    pressed($('public').parentElement!,$(priv?'private':'public'))
    lock()
}
async function diary(unlock=false){
    diaryMode(unlock)
    const id=diaryId
    const items=await y.listDiary(unlock?{kind:'private_diary',unlockPrivate:true}:{kind:'diary'})
    if(id!==diaryId||$('brain').hidden) return
    if(unlock){put('privacy','已在本机解锁，离开此页或切换窗口即锁定。');$('unlock').hidden=true}
    put('entries',items.length?'':'暂无日记')
    for(const item of items){
        const line=add($('entries'),'div','','entry')
        add(line,'small',(unlock?'私人 · ':'公开 · ')+new Date(item.created_at).toLocaleString('zh-CN'))
        add(line,'div',item.body)
    }
}
click('public',()=>diary())
click('private',()=>diaryMode(true))
click('unlock',()=>diary(true))
async function refresh(){
    const b=await y.inspectBrain()
    context(b)
    $('rules').replaceChildren()
    add($('rules'),'p',b.ruleIntegrity.complete?'六份原件校验通过，四份运行中，两份仅供对照':'规则未齐，缺少 '+b.ruleIntegrity.missing.join('、'))
    for(const rule of b.rules){
        const row=add($('rules'),'div','','rule')
        add(row,'span',new Map([['qq-chat-v2','二代聊天规矩'],['roles/玥.md','玥角色卡'],['canon.json','基本设定']]).get(rule.name)??'聊天设定')
        add(row,'span',rule.sha?'原文完整保留':'尚未导入',rule.sha?'good':'waiting')
        add(row,'small',number(rule.chars)+' 字')
        add(row,'code',rule.sha?'校验码  '+rule.sha:'—')
    }
    put('revision','聊天记忆版本 '+b.revision+'　·　待整理 '+b.uncompressedTurns+' 轮')
    put('hash','prefixHash  '+b.prefixHash)
    put('handoff',b.handoff||'暂时没有近况摘要')
    put('cardTitle','当前 '+b.counts.active+' 张 · 历史 '+b.counts.historical+' 张')
    put('diaryTitle','公开 '+b.counts.diary+' 篇 · 私人 '+b.counts.private_diary+' 篇')
    $('bars').replaceChildren()
    const totals=['persona','rules','episode','snapshot','handoff'].map(kind=>({
        kind,tokens:b.segments.reduce((n,s)=>n+(s.kind===kind?Number(s.tokens):0),0)
    }))
    for(const part of totals){
        const row=add($('bars'),'div','','bar')
        add(row,'span',new Map([['persona','角色'],['rules','规则'],['episode','往事'],['snapshot','记忆卡片'],['handoff','近况']]).get(part.kind)!)
        const bar=add(row,'progress') as HTMLProgressElement
        bar.max=Math.max(1,...totals.map(p=>p.tokens))
        bar.value=part.tokens
        add(row,'small',number(part.tokens))
    }
    if(!$('brain').hidden) await Promise.all([cards(),search()])
    await usage()
}
window.addEventListener('yue-refresh',()=>{if(installState.shuttingDown) return;void refresh().catch(handle);void Promise.all([monitor(),live()]).catch(handle)})
click('refresh',async()=>{await y.refreshHandoff();await refresh();toast('近况摘要已更新')})
click('reflect',async()=>{const ids=await y.runReflection();await refresh();toast('今日小结 · 新增 '+ids.length+' 张卡片')})
function sliders(){
    for(const b of document.querySelectorAll<HTMLButtonElement>('[data-k]')) b.setAttribute('aria-pressed',String(Number(b.dataset.k)*1000===+field('soft').value))
    for(const id of ['soft','keep']){
        const f=field(id)
        f.style.setProperty('--value',100*(+f.value- +f.min)/(+f.max- +f.min)+'%')
    }
    put('threshold','记忆整理上限 · '+Number(field('soft').value)/10000+' 万')
    put('recent','保留最近 '+field('keep').value+' 轮')
}
field('soft').oninput=field('keep').oninput=sliders
for(const b of document.querySelectorAll<HTMLButtonElement>('[data-k]')) b.onclick=()=>{
    field('soft').value=b.dataset.k+'000'
    sliders()
}
const provider=()=>field('provider').value as Config['provider']
let profiles:Awaited<ReturnType<typeof y.getSettings>>['providerProfiles']={}
const names:Record<string,string>={'opencode-go':'OpenCode Go',deepseek:'DeepSeek','openai-compatible':'OpenAI 兼容',mock:'离线演示'}
const effortOptions=Array.from(($('effort') as HTMLSelectElement).options)
function renderEfforts(value=field('effort').value){
    const allowed=efforts(provider(),field('modelId').value)
    $('effort').replaceChildren(...effortOptions.filter(o=>allowed.includes(o.value)))
    field('effort').value=allowed.includes(value)?value:'high'
}
field('modelId').oninput=()=>renderEfforts()
const picker=$('picker') as HTMLDialogElement
let pickerVersion=0
function closePicker(){
    pickerVersion++
    if(picker.open) picker.close()
}
$('closePicker').onclick=closePicker
picker.onclick=e=>{
    if(e.target!==picker) return
    const r=picker.getBoundingClientRect()
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom) closePicker()
}
field('url').oninput=closePicker
click('fetchModels',async()=>{
    const params={provider:provider(),baseUrl:field('url').value.trim(),apiKey:field('key').value.trim(),clearApiKey:field('clear').checked}
    const request=++pickerVersion
    const search=field('searchModel'),confirm=field('chooseModel')
    search.value=''
    search.oninput=search.onkeydown=null
    confirm.disabled=true
    put('modelList','正在获取可用模型…')
    put('modelCount',names[params.provider])
    picker.showModal()
    search.focus()
    let models:string[]
    try{models=await y.fetchModels(params)}
    catch(e){
        if(request===pickerVersion&&picker.open){
            put('modelList',String(e).includes('KEY_ORIGIN_CHANGED')?'地址已更换，请重新输入密钥。':
                String(e).includes('AUTH')?'密钥无效或没有读取权限。':'暂时无法获取模型，请检查服务地址与连接。')
        }
        return
    }
    if(request!==pickerVersion||!picker.open||params.provider!==provider()) return
    let choice=field('modelId').value
    const list=$('modelList')
    const select=(model:string)=>{
        choice=model
        for(const b of list.querySelectorAll('button')) b.setAttribute('aria-pressed',String(b.value===model))
        confirm.disabled=false
    }
    const show=()=>{
        const filtered=models.filter(m=>m.toLowerCase().includes(search.value.trim().toLowerCase()))
        put('modelCount',names[params.provider]+' · '+filtered.length+' 个模型')
        put('modelList',filtered.length?'':'没有匹配的模型')
        confirm.disabled=!filtered.includes(choice)
        for(const model of filtered){
            const b=add(list,'button') as HTMLButtonElement
            b.value=model
            b.setAttribute('aria-pressed',String(model===choice))
            add(b,'span',model)
            if(model===field('modelId').value) add(b,'small','当前使用')
            b.append(icon('check'))
            b.onclick=()=>select(model)
            b.ondblclick=()=>{select(model);confirm.click()}
        }
        list.querySelector('button[aria-pressed=true]')?.scrollIntoView({block:'nearest'})
    }
    confirm.onclick=()=>{
        if(confirm.disabled||request!==pickerVersion) return
        field('modelId').value=choice
        renderEfforts()
        closePicker()
    }
    search.oninput=show
    search.onkeydown=e=>{
        const top=list.querySelector('button')
        if(e.key==='ArrowDown') top?.focus()
        if(e.key==='Enter'&&top){
            if(confirm.disabled) select(top.value)
            confirm.click()
        }
    }
    show()
})
function selectProvider(){
    const id=provider(),p=profiles[id]
    const preset=providers[id as keyof typeof providers]??providers['openai-compatible']
    field('url').value=p?.baseUrl??preset.baseUrl
    field('modelId').value=p?.model??preset.model
    field('utility').value=p?.utilityModel??''
    renderEfforts(p?.reasoningEffort??'high')
    $('goHint').hidden=id!=='opencode-go'
    closePicker()
    field('key').value=''
    field('key').placeholder=p?.apiKeyTail||'该服务商尚未填写密钥'
    field('clear').checked=false
    field('clear').disabled=!p?.hasApiKey
    $('providers').querySelector<HTMLElement>('.fields')!.hidden=id==='mock'
    for(const b of $('providerList').querySelectorAll('button')) b.setAttribute('aria-pressed',String(b.value===id))
}
function options(id:string){
    const select=$('provider') as HTMLSelectElement
    select.replaceChildren()
    const list=$('providerList')
    list.replaceChildren()
    for(const [key,name] of Object.entries(names)){
        select.add(new Option(name,key))
        const b=add(list,'button') as HTMLButtonElement
        b.value=key
        add(b,'strong',name)
        const ready=key==='mock'||profiles[key]?.hasApiKey
        add(b,'small',key==='mock'?'本机可用':ready?'已就绪':'未配置',ready?'good':'')
        b.onclick=()=>{if(select.value!==key){select.value=key;selectProvider()}}
    }
    select.value=id
    selectProvider()
}
field('provider').onchange=selectProvider
click('addProvider',()=>{
    let n=2
    while(names['openai-compatible-'+n]) n++
    names['openai-compatible-'+n]='兼容节点 '+n
    options('openai-compatible-'+n)
})
let updateRequest=0,checkedOnStart=false
function resetOffer(){
    updateRequest++
    field('installUpdate').disabled=true
    $('offer').hidden=$('notes').hidden=true
}
function renderChanges(entries:Awaited<ReturnType<typeof y.getChangelog>>){
    $('changelog').replaceChildren()
    for(const entry of entries){
        const row=add($('changelog'),'div','','releaseNote')
        add(row,'strong','v'+entry.version)
        add(row,'time',entry.releasedAt)
        const list=add(row,'ul')
        for(const note of entry.notes) add(list,'li',note)
    }
}
let localChanges:Awaited<ReturnType<typeof y.getChangelog>>=[]
void y.getChangelog().then(entries=>{
    localChanges=entries
    if(!$('changelog').childElementCount) renderChanges(entries)
}).catch(handle)
function showUpdate(result:Awaited<ReturnType<typeof y.checkUpdate>>){
    resetOffer()
    renderChanges(result.changelog??localChanges)
    $('updateStatus').classList.toggle('installing',result.status==='installing')
    put('updateStatus',result.message)
    if(result.status!=='available') return
    put('updateStatus',result.message+' · '+(result.size/1048576).toFixed(1)+' MB')
    put('offer',result.message)
    $('offer').hidden=field('installUpdate').disabled=false
    $('notes').replaceChildren()
    for(const note of result.notes) add($('notes'),'li',note)
    $('notes').hidden=!result.notes.length
}
async function checkUpdates(){
    resetOffer()
    const request=updateRequest
    put('updateStatus','正在检查更新…')
    const result=await y.checkUpdate()
    if(request===updateRequest) showUpdate(result)
}
click('offer',()=>{
    document.querySelector<HTMLButtonElement>('[data-view="settings"]')!.click()
    $('updates').scrollIntoView({block:'center'})
})
field('updateDir').oninput=()=>{resetOffer();put('updateStatus','请先保存新的更新包目录。')}
async function saveDirectory(){
    await y.updateSettings({updateDir:field('updateDir').value.trim()})
    await checkUpdates()
}
click('saveDir',saveDirectory)
click('checkUpdate',async()=>{
    if((await y.getSettings()).updateDir!==field('updateDir').value.trim()) return saveDirectory()
    await checkUpdates()
})
$('installUpdate').onclick=()=>installState.run(async()=>{
    field('installUpdate').disabled=true
    try{
        const result=await y.installUpdate()
        if(result.status==='cancelled') field('installUpdate').disabled=false
        else showUpdate(result)
        return result.status==='installing'
    }catch(e){
        if(ipcMessage(e)){
            resetOffer()
            put('updateStatus','更新未完成，请重新检查更新。')
        }
        return false
    }
},()=>Promise.all([live(),monitor(),settings()])).catch(handle)
async function settings(){
    const [s,d,login]=await Promise.all([y.getSettings(),y.getDoctor(),y.loginSettings()])
    put('build',login.build.split(' ')[0])
    put('version','当前版本 '+login.build)
    markTheme(s.theme)
    displayActivity(s.traceLevel,s.showActivity)
    for(const [slot,file] of [['avatar-yue',s.yueAvatar],['avatar-user',s.userAvatar],['chat-bg',s.chatBg]] as const)
        displayMedia(slot,file?'yue-media://custom/'+slot+'?v='+Date.now():null)
    previewSlider('chatBgPosition',s.chatBgPosition)
    fitBackground(s.chatBgFit)
    previewSlider('chatBgOpacity',s.chatBgOpacity??0.35)
    previewSlider('chatBgBlur',s.chatBgBlur??2)
    field('webSearch').checked=s.webSearchEnabled
    field('updateDir').value=s.updateDir
    if(!checkedOnStart&&!login.smoke){
        checkedOnStart=true
        void checkUpdates().catch(handle)
    }
    field('login').checked=login.enabled
    profiles=s.providerProfiles
    for(const id of Object.keys(profiles)) names[id]??='兼容节点 '+id.split('-').at(-1)
    options(s.provider)
    field('soft').value=String(s.softCompactTokens)
    field('keep').value=String(s.keepRecentTurns)
    field('tray').checked=s.minimizeToTray
    $('capacityHint').textContent=s.autoCompact?'满 100% 后先备份原话，再自动在后台整理。每天 23:20 写小结。':'自动整理已关闭，可在设置中重新开启。'
    field('auto').checked=s.autoCompact
    sliders()
    put('paths',d.dataDir+'\n'+d.dbPath+'\nElectron '+d.electron+' · SQLite '+d.sqlite)
    put('fts',d.fts5?'记忆检索正常':'仅可简单搜索')
    $('fts').classList.toggle('idle',!d.fts5)
    for(const id of ['model','modelState']){
        put(id,s.provider==='mock'?'离线演示':s.model||'未设置模型')
        $(id).title=s.model
        if(id==='model') $(id).parentElement!.title='当前模型 · '+($(id).textContent||s.model)
    }
    $('modelState').classList.toggle('idle',!s.hasApiKey&&provider()!=='mock')
}
async function save(){
    const updateDir=field('updateDir').value.trim(),changed=updateDir!==(await y.getSettings()).updateDir
    const slot=profiles[provider()]
    if(slot?.hasApiKey&&!field('clear').checked&&!field('key').value.trim()&&
        URL.parse(slot.baseUrl)?.origin!==URL.parse(field('url').value)?.origin&&URL.parse(field('url').value))
        throw Error('KEY_ORIGIN_CHANGED')
    await y.updateSettings({updateDir,provider:provider(),baseUrl:field('url').value,model:field('modelId').value,
        utilityModel:field('utility').value,reasoningEffort:field('effort').value as Config['reasoningEffort'],
        apiKey:field('key').value,clearApiKey:field('clear').checked,softCompactTokens:+field('soft').value,
        keepRecentTurns:+field('keep').value,autoCompact:field('auto').checked,minimizeToTray:field('tray').checked})
    const enabled=field('login').checked
    if(enabled!==(await y.loginSettings()).enabled&&(await y.loginSettings(enabled)).enabled!==enabled) throw Error('LOGIN_SETTING_FAILED')
    await Promise.all([settings(),refresh()])
    if(changed) await checkUpdates()
}
click('save',async()=>{await save();toast('设置已保存')})
click('test',async()=>{await save();await y.testConnection();toast('连接成功');await usage()})
click('exportPack',async()=>{
    const file=await y.exportPack()
    if(file){put('backupPath',file);toast('换机包已保存')}
})
click('restorePack',async()=>{
    const file=await y.restorePack()
    if(file){await settings();await refresh();put('backupPath','恢复前的备份保存在 '+file);toast('记忆已恢复，QQ 已暂停回复')}
})
click('backup',async()=>{put('backupPath',(await y.backupNow()).path);toast('备份校验通过')})
field('source').oninput=()=>{field('import').disabled=true;put('report','')}
async function scan(dryRun:boolean){
    const sourceRoot=field('source').value
    field('import').disabled=true
    const report=await y.importLegacy({sourceRoot,dryRun})
    if(sourceRoot!==field('source').value) return
    put('report',dryRun?(report.semantic_pass?'检查通过，可以导入。':'检查未通过，请核对旧版文件夹。'):'导入已完成，请核对下方详情。')
    add($('report'),'p',report.ruleSync.complete?'六份规则校验通过':'规则未齐，缺少 '+report.ruleSync.missing.join('、'))
    const details=add($('report'),'details')
    add(details,'summary','查看技术详情').append(icon('right'))
    add(details,'code',JSON.stringify(report,null,2))
    field('import').disabled=!(dryRun&&report.semantic_pass)
}
click('preview',()=>scan(true))
$('import').onclick=()=>void scan(false).catch(handle)
async function showMap(){
    const data=await y.getBrainMap(),m=data.memory
    const root=$('mapContent')
    const expanded=new Map(Array.from(root.querySelectorAll('details[open]'),d=>[d.id,d.querySelector('pre')?.scrollTop??0]))
    root.replaceChildren()
    function card(title:string,glyph:string){
        const el=add(root,'article')
        add(el,'h2',title).prepend(icon(glyph))
        return el
    }
    const flow=add(card('她现在怎么回你消息','map'),'div','','mapGrid')
    const loaded=data.assets.some(a=>a.current&&a.kind==='v2')
    const steps=[
        ['收到你的 QQ 消息',data.running?'允许回复':'当前未开启主人私聊回复'],
        ['连发合并等待','当前 '+data.batchWindowSec+' 秒'],
        ['组装脑内上下文',(loaded?'原文规矩、角色卡、':'原文规矩与角色卡未导入 · ')+'记忆召回、最近 '+data.keepRecentTurns+' 轮与时间感'],
        ['主模型思考与调工具',data.provider+' · '+data.model+' · 思考档位 '+data.effort],
        ['检查后发送','防误引用、禁词检查 → 拆条间隔发送'],
        ['记入实况日志',data.autoCompact?'满 '+data.softCompactWan+' 万自动无痛整理':'自动整理已关闭']
    ] as const
    steps.forEach(([title,detail],i)=>{
        const node=add(flow,'div')
        add(node,'strong','①②③④⑤⑥'[i]+' '+title)
        add(node,'p',detail)
    })
    const rules=card('她正在遵循哪些原文规则与 Markdown','book')
    add(rules,'p',data.assets.length?'当前版本与历史封存分开标注，校验码对应未脱敏的原件。':'尚未导入封存原件。')
    for(const a of data.assets){
        const item=add(rules,'details') as HTMLDetailsElement
        item.id='asset-'+a.kind+'-'+a.sha
        item.open=expanded.has(item.id)
        const summary=add(item,'summary'),info=add(summary,'span')
        add(info,'strong',a.name+' · '+(a.current&&['role','canon','wake','v2'].includes(a.kind)?'当前':'封存'))
        add(info,'p',a.purpose+' · '+a.chars+' 字符')
        add(info,'small',a.path+' · SHA-256 '+a.sha)
        const toggle=add(summary,'span',item.open?'收起原文':'展开查看原文','readRule')
        item.ontoggle=()=>{toggle.textContent=item.open?'收起原文':'展开查看原文'}
        if(a.redacted) add(item,'small','敏感内容已隐藏')
        add(item,'pre',a.body).scrollTop=expanded.get(item.id)??0
    }
    const mods=card('她现在拥有的全部能力与模块清单','layers')
    add(mods,'p','绿色表示当前可运行。暂停回复时，本地后台任务仍可执行。')
    const grid=add(mods,'div','','mapGrid modules')
    for(const c of data.capabilities){
        const el=add(grid,'div')
        add(el,'strong',c.name,c.runnable?'ready':'inactive')
        add(el,'p',!c.configured?'配置未开启':c.runnable?'配置已启用 · 可运行':'配置已启用 · 暂停中')
        add(el,'small',c.lastSuccessAt?'上次成功 · '+new Date(c.lastSuccessAt).toLocaleString('zh-CN'):'暂无成功记录')
        add(el,'p',c.detail)
    }
    add(mods,'p','尚未接入（二期预留） · '+data.planned.join(' / '))
    add(mods,'h3','最近的本地反馈')
    if(!data.feedback.length) add(mods,'p','暂无反馈')
    for(const item of data.feedback){
        const level=item.level==='error'?'错误':item.level==='info'?'提示':'警告'
        add(mods,'small',new Date(item.at).toLocaleString('zh-CN')+' · '+level)
        add(mods,'p',item.message)
    }
    const layers=add(card('她的四层记忆怎么配合','layers'),'div','','mapGrid modules')
    for(const [title,text] of [
        ['最近对话',m.uncompressedTurns+' 轮未整理'],
        ['轻记忆',m.topics+' 个当前话题 · '+m.pending+' 个未完念头'],
        ['长期记忆',m.active+' 张活跃卡 · '+m.historical+' 张历史卡'],
        ['日记',m.diary+' 篇公开 · '+m.private_diary+' 篇私人（本地锁定）']
    ] as const){
        const el=add(layers,'div')
        add(el,'strong',title)
        add(el,'p',text)
    }
}
click('reloadMap',showMap)
const nav=document.querySelectorAll<HTMLButtonElement>('[data-view]')
for(const b of nav) b.onclick=()=>{
    lock()
    for(const item of nav){
        const active=item===b
        item.classList.toggle('selected',active)
        item.classList.toggle('is-active',active)
        if(active) item.setAttribute('aria-current','page')
        else item.removeAttribute('aria-current')
    }
    for(const section of document.querySelectorAll('section')) section.hidden=section.id!==b.dataset.view
    if(b.dataset.view==='map') void showMap().catch(handle)
    if(b.dataset.view==='brain') void Promise.all([refresh(),diary()]).catch(handle)
    if(b.dataset.view==='qq') void loadQq().catch(handle)
    if(b.dataset.view==='usage') void usage().catch(handle)
    if(b.dataset.view==='live'){void Promise.all([live(),monitor()]).catch(handle)}
}
const labels={httpUrl:'HTTP 地址',wsUrl:'WebSocket 地址',httpToken:'HTTP Token',wsToken:'WS Token',ownerQQ:'主人 QQ',botUin:'机器人 QQ（可选）',allowPrivate:'私聊白名单',allowGroups:'群白名单',legacyConsolePort:'附加旧版端口（始终检查 3100）',batchWindowMs:'等待连续消息的时间（毫秒）'}
const qqKeys=Object.keys(labels) as (keyof typeof labels)[]
for(const k of qqKeys){
    const input=add(add($('qfields'),'label',labels[k]),'input') as HTMLInputElement
    input.id='q'+k
    if(k.endsWith('Token')) input.type='password'
}
async function loadQq(){
    const c=(await y.getSettings()).qq
    for(const k of qqKeys){
        const input=field('q'+k)
        if(k==='wsToken'||k==='httpToken'){
            input.value=''
            input.placeholder=(k==='wsToken'?c.hasWsToken:c.hasHttpToken)?'已保存，留空沿用':'未设置'
        }else input.value=String(c[k])
    }
    field('autoActive').checked=c.autoActiveOnStart
    field('proactive').checked=c.proactiveEnabled
    const quota=$('activeQuota')
    quota.replaceChildren()
    for(const n of [...new Set([4,6,8,c.maxPerDay])].sort((a,b)=>a-b)){
        const button=add(quota,'button',n+' 次') as HTMLButtonElement
        button.setAttribute('aria-pressed',String(n===c.maxPerDay))
        button.onclick=async()=>{
            const buttons=quota.querySelectorAll('button')
            buttons.forEach(b=>b.disabled=true)
            try{
                await y.updateQqConfig({maxPerDay:n})
                buttons.forEach(b=>b.setAttribute('aria-pressed',String(b===button)))
            }catch(e){handle(e)}
            finally{buttons.forEach(b=>b.disabled=false)}
        }
    }
    field('enabled').checked=c.enabled
    field('stopped').checked=c.legacyBridgeConfirmedStopped
    field('home').value=c.snowlumaHomeDir
    field('qqntPath').value=c.qqntPath
    field('autoLaunchCompanion').checked=c.autoLaunchCompanion
    field('autoLaunchCompanion').disabled=false
    await monitor()
}
type Status=Awaited<ReturnType<typeof y.getQqStatus>>
type QqSettings=Awaited<ReturnType<typeof y.getSettings>>['qq']
const mask=(id:string)=>'•••'+id.slice(-3)
const checks=[
    ['已开启回复','当前处于静音模式'],
    ['你已允许回复','等待你允许回复'],
    ['只有这份玥在回复','尚未点「开始回 QQ」'],
    ['已确认关掉旧版','还没勾选「我已关掉旧版」'],
    ['旧版程序已关闭','检测到旧版程序还在运行'],
    ['机器人号在线且正确','机器人号离线或不匹配'],
    ['已选好回复对象','还没选择回复对象']
]
function nextStep(s:Status,c:QqSettings){
    if(s.canSend) return ['玥现在正在 QQ 里陪你聊天。想让她先安静一会儿，点「暂停回 QQ（临时静音）」就行。']
    if(s.accountOnline&&c.botUin&&s.login&&s.login!==c.botUin)
        return ['登录的 QQ 号与机器人号不一致，请切换账号或检查设置。','configure','recheck']
    if(!s.enabled||!s.connected||!s.accountOnline||!s.good)
        return ['请先启动 QQ，登录机器人账号后等待连接。','launchCompanion','recheck']
    if(!s.checks[5]!.ok) return ['还没核对好机器人号，请检查连接设置后刷新。','configure','recheck']
    if(!s.checks[4]!.ok) return ['检测到旧版程序还在运行，请关掉旧版后刷新连接状态。','recheck']
    if(!s.checks[6]!.ok) return ['还没选好回复对象，请在连接设置里填写私聊或群聊白名单并保存。','configure']
    if(!s.checks[3]!.ok) return ['已经连上 QQ 啦！确认旧版已经关掉后，点「我已关掉旧版」。','confirmOld']
    if(s.problem.includes('独占')) return ['另一份玥可能正在回复，请退出另一份程序后刷新。','recheck']
    return ['全部准备好了！点右上角「让玥开始回 QQ」，她就会在 QQ 里回你了。']
}
let monitorId=0,lastMonitor=''
async function monitor(){
    if(installState.shuttingDown) return
    const id=++monitorId
    const [s,receipts,{qq:c}]=await Promise.all([y.getQqStatus(),y.listDeliveries(12),y.getSettings()])
    if(id!==monitorId) return
    const snapshot=JSON.stringify([{...s,lastPacketAgoMs:null,heartbeatAgeMs:null},receipts,c,s.rooms.some(r=>r.sleepUntil>Date.now())])
    if(snapshot===lastMonitor) return
    lastMonitor=snapshot
    $('badge').classList.toggle('waiting',!s.canSend)
    put('badge',s.canSend?'正在回 QQ':!s.connected?'QQ 未连接':'已静音（只看不回）')
    $('active').hidden=s.mode==='active'
    $('shadow').hidden=$('pauseHint').hidden=s.mode!=='active'
    const [guide,...actions]=nextStep(s,c)
    put('guide',guide)
    for(const action of ['launchCompanion','recheck','confirmOld','configure']) $(action).hidden=!actions.includes(action)
    const online=s.enabled&&s.connected&&s.accountOnline&&s.good
    put('liveBadge',s.canSend?'正在回 QQ':online?'已静音 · 只看不回':'待命中')
    $('live').classList.toggle('online',online)
    $('live').classList.toggle('replying',s.canSend)
    put('linkState',online?'已连接':'QQ 未连接')
    put('mirrorText',online?'QQ 实况同步中 · 实时映射你的私聊':'QQ 未连接 · 仅显示已同步的私聊')
    const target=s.mode==='active'?'shadow':!online?'launchCompanion':s.checks.slice(3).every(check=>check.ok)?'active':'qq'
    const quick=$('quick')
    quick.replaceChildren(icon(s.canSend?'pause':'play'),s.canSend?'暂停回 QQ':'开始回 QQ')
    quick.classList.toggle('gold',s.canSend)
    quick.classList.toggle('primary',!s.canSend)
    quick.title=s.canSend?'临时静音，停止发送 QQ 消息':online?'仅在安全检查通过后回复':'先启动 QQ 并连接，确认后再回复'
    quick.dataset.target=target
    put('connection',online?'已连上 QQ（机器人号 '+mask(s.login)+' 在线）':'还没连上 QQ')
    $('connection').className=online?'good':'waiting'
    put('target',c.allowPrivate.length===1&&c.allowPrivate[0]===c.ownerQQ&&!c.allowGroups.length?
        '仅回复你的私聊（尾号 '+mask(c.ownerQQ)+'）':c.allowPrivate.length+c.allowGroups.length?
        '仅回复指定的 '+c.allowPrivate.length+' 个私聊和 '+c.allowGroups.length+' 个群聊':'还没选择回复对象')
    $('locks').replaceChildren()
    for(const [i,check] of s.checks.entries()){
        const waiting=s.mode==='shadow'&&i<3
        const pending=i===4&&(!s.enabled||!s.login||!!s.problem&&!online)
        add($('locks'),'li',pending?'连上 QQ 后检查旧版程序':checks[i]![check.ok?0:1],pending?'idle':check.ok?'good':waiting?'waiting':'bad')
    }
    const unread=s.rooms.reduce((sum,r)=>sum+r.unread,0)
    const chatting=s.rooms.some(r=>r.sleepUntil<=Date.now()&&r.mode!=='diving')
    put('rooms',(chatting?'正在聊天':'潜水待机')+' · '+(unread?unread+' 条未读':'暂无未读'))
    put('deliveries',receipts.length?'':'还没有发过 QQ 消息')
    for(const r of receipts){
        const row=add($('deliveries'),'div','','row')
        add(row,'time',new Date(r.at).toLocaleTimeString())
        add(row,'span',(r.thread.startsWith('qq:group:')?'群聊':'私聊')+' · 第 '+(r.part+1)+' 条')
        const states:Record<string,string>={confirmed:'已送达',failed:'发送失败',pending:'等待发送',sending:'发送中',unknown:'可能已送达，请去 QQ 看一眼'}
        add(row,'strong',states[r.state]??'请去 QQ 核对',r.state==='confirmed'?'good':r.state==='failed'?'bad':'waiting')
        if(r.state==='failed'){
            const btn=add(row,'button','重新发一次') as HTMLButtonElement
            btn.disabled=!s.canSend
            if(btn.disabled) btn.title='开始回 QQ 后才能重发'
            btn.onclick=()=>{btn.disabled=true;void y.retryDelivery(r.id).then(monitor).catch(handle)}
        }
    }
}
function companionSettings(){
    return {qqntPath:field('qqntPath').value,snowlumaHomeDir:field('home').value,
        autoLaunchCompanion:field('autoLaunchCompanion').checked}
}
click('configure',()=>{
    for(const id of ['advanced','pathsPanel']) ($(id) as HTMLDetailsElement).open=true
    $('pathsPanel').scrollIntoView()
})
field('autoLaunchCompanion').onchange=async()=>{
    const box=field('autoLaunchCompanion')
    box.disabled=true
    try{
        const c=await y.updateQqConfig({autoLaunchCompanion:box.checked})
        box.checked=c.autoLaunchCompanion
        toast((box.checked?'已开启':'已关闭')+'自动启动。')
    }catch(e){box.checked=!box.checked;handle(e)}
    finally{box.disabled=false;void monitor().catch(handle)}
}
click('confirmOld',async()=>{
    await y.updateQqConfig({legacyBridgeConfirmedStopped:true})
    field('stopped').checked=true
    await monitor()
    toast('已记录，正在重新连接 QQ。')
})
async function recheck(){
    const s=await y.testSnowLuma()
    await monitor()
    toast(s.checks[5]!.ok?'已连上 QQ':!s.enabled?'请先点「启动 QQ 并连接」':'还没连上，请确认机器人号已登录，或检查高级设置中的地址和密钥。')
}
click('recheck',recheck)
click('launchCompanion',async()=>{
    const c=(await y.getSettings()).qq
    const result=await y.launchCompanion()
    const failed=[result.qqnt,result.snowluma].some(v=>v==='failed'||v==='missing')
    if(!c.enabled&&c.httpUrl&&c.wsUrl) await y.updateQqConfig({enabled:true})
    field('enabled').checked=true
    await monitor()
    if(failed) toast('没能自动启动全部程序，请在高级设置中检查 QQ 和连接服务的路径。')
    else toast('请在 QQ 窗口登录机器人号，玥会自动连接。')
    await y.testSnowLuma()
    await monitor()
    // Allow time for the login window before the normal minute-long status poll.
    for(const delay of [5000,15000,30000]) window.setTimeout(async()=>{
        if(installState.shuttingDown) return
        try{
            const s=await y.getQqStatus()
            if(!installState.shuttingDown&&s.enabled&&!s.accountOnline){await y.testSnowLuma();await monitor()}
        }catch(e){handle(e)}
    },delay)
})
click('qsave',async()=>{
    const patch=Object.fromEntries(qqKeys.flatMap(k=>{
        const v=field('q'+k).value.trim()
        if(k.endsWith('Token')&&!v) return []
        return [[k,k.startsWith('allow')?v.split(/[,，\s]+/).filter(Boolean):k==='batchWindowMs'||k==='legacyConsolePort'?Number(v):v]]
    }))
    await y.updateQqConfig({...patch,...companionSettings(),enabled:field('enabled').checked,legacyBridgeConfirmedStopped:field('stopped').checked})
    await loadQq()
    await live()
    toast('连接设置已保存，正在检查回复权限。')
})
click('discover',async()=>{await y.discoverSnowLuma(field('home').value);await loadQq()})
click('qtest',recheck)
field('autoActive').onchange=async()=>{
    const box=field('autoActive')
    box.disabled=true
    try{await y.updateQqConfig({autoActiveOnStart:box.checked})}
    catch(e){box.checked=!box.checked;handle(e)}
    finally{box.disabled=false;void monitor().catch(handle)}
}
field('proactive').onchange=()=>{
    const box=field('proactive')
    void y.updateQqConfig({proactiveEnabled:box.checked}).catch(e=>{box.checked=!box.checked;handle(e)})
}
click('shadow',async()=>{await y.setQqMode('shadow');await monitor()})
click('active',async()=>{
    const [s,{qq:c}]=await Promise.all([y.getQqStatus(),y.getSettings()])
    if(s.canSend||!s.enabled||!s.checks.slice(3).every(check=>check.ok)){
        toast(nextStep(s,c)[0]!)
        $('guide').scrollIntoView({block:'nearest'})
    }else{
        const result=await y.setQqMode('active')
        if(!result.canSend) toast(nextStep(result,c)[0]!)
    }
    await monitor()
})
click('quick',()=>{
    const id=$('quick').dataset.target
    if(id==='qq'||id==='launchCompanion') document.querySelector<HTMLButtonElement>('[data-view="qq"]')!.click()
    if(id&&id!=='qq') $(id).click()
})
try{
    await Promise.all([settings(),live(),refresh(),monitor()])
    document.body.dataset.ready='true'
}catch(e){handle(e);console.error('DESKTOP_INIT_FAILED')}
window.setInterval(()=>{if(!installState.shuttingDown&&(!$('qq').hidden||!$('live').hidden)) void monitor().catch(handle)},2500)
