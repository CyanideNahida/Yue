import {changelog} from './changelog.js'
import type {BrowserWindow} from 'electron'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'

// This function runs in the same isolated renderer as the normal application.
// Exercise buttons instead of patching DOM attributes for screenshots.
async function navigate(view:string,theme:string,narrow:boolean,version:string){
    const $=(selector:string)=>document.querySelector<HTMLElement>(selector)!
    const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))
    const check=(ok:boolean,what:string)=>{if(!ok) throw Error(what+' '+view+' '+theme)}
    const until=async(fn:()=>boolean|Promise<boolean>,what='wait')=>{
        for(let n=0;n<75;n++){if(await fn()) return;await pause(25)}
        throw Error('UI_TIMEOUT '+what+' '+view+' '+theme)
    }
    const go=(name:string)=>$('nav [data-view="'+name+'"]').click()
    if(document.documentElement.dataset.theme!==theme){
        const group=theme==='dark'?'.themes':'.theme-dock'
        $(group+' [data-theme-id="'+theme+'"]').click()
    }
    go(view)
    await until(async()=>document.documentElement.dataset.theme===theme&&(await window.yue.getSettings()).theme===theme,'theme')
    await pause(140)
    const root=$('#'+view)
    if(view==='settings'){
        const local=$('#exportPack').closest('details')!
        local.open=true
        check(!!$('#restorePack')&&local.scrollWidth<=local.clientWidth+1,'PACK_WIDTH')
        local.open=false
        const drawer=$('#changelogDrawer') as HTMLDetailsElement
        check(!drawer.open&&drawer.querySelectorAll('.releaseNote').length>=7,'CHANGELOG')
        $('#changelogDrawer summary').click()
        check(drawer.open&&drawer.scrollWidth<=drawer.clientWidth+1&&drawer.innerText.includes('v'+version),'CHANGELOG_WIDTH')
        $('#changelogDrawer summary').click()
        if(narrow) $('#providerList button[value="mock"]').click()
        $('#providerList button[value="opencode-go"]').click()
        await pause(200)
        check(!!$('#providerList button[value="opencode-go"][aria-pressed=true]')&&document.querySelectorAll('#providerList button[aria-pressed=true]').length===1,'PROVIDER')
        check(!$('#effort option[value=medium]')&&!!$('#fetchModels')&&$('#modelId') instanceof HTMLInputElement,'EFFORTS')
        check($('#modelId') instanceof HTMLInputElement&&($('#modelId') as HTMLInputElement).value==='deepseek-v4.1-flash','MODEL')
        check(!!$('.themes [aria-pressed=true][data-theme-id="'+theme+'"]'),'THEME_CARD')
    }
    check(document.querySelectorAll('nav [data-view]').length===6,'NAV_COUNT')
    if(view==='qq'){
        await until(()=>!!$('#activeQuota button[aria-pressed=true]'),'quota-ready')
        const buttons=Array.from(document.querySelectorAll<HTMLButtonElement>('#activeQuota button'))
        check(buttons.map(b=>b.textContent).join('/')==='4 次/6 次/8 次','ACTIVE_OPTIONS')
        check(buttons[1]?.getAttribute('aria-pressed')==='true','ACTIVE_DEFAULT')
        if(theme==='navy'&&!narrow){
            for(const i of [0,2,1]){
                buttons[i]!.click()
                await until(async()=>!buttons[i]!.disabled&&buttons[i]!.getAttribute('aria-pressed')==='true'&&
                    (await window.yue.getSettings()).qq.maxPerDay===[4,6,8][i],'quota-save')
            }
        }
    }
    if(view==='usage') await until(()=>$('#cacheHealth').innerText.includes('缓存健康'),'cache-health')
    if(view==='map') await until(()=>document.querySelectorAll('#map article').length===4&&document.querySelectorAll('#map article:first-child .mapGrid>div').length===6)
    if(view==='brain'){
        if(!narrow||theme==='navy'){
            $('[data-state=upcoming]').click()
            await until(()=>$('#cards button')?.textContent==='标记完成'&&!!$('#entries .entry'),'近期安排')
            const entry=$('#cards .entry')
            check(entry.innerText.includes('待完成')&&entry.innerText.includes('相机')&&entry.scrollWidth<=entry.clientWidth+1,'UPCOMING')
            if(narrow&&theme==='navy'){
                $('#cards button').click()
                await until(()=>$('#cards').innerText.includes('这两天没有待办安排'),'完成安排')
            }
        }
        $('[data-state=active]').click()
        await until(()=>!!$('#cards button')&&$('#cards button').textContent!=='标记完成')
        const columns=getComputedStyle($('#cards')).gridTemplateColumns.split(' ').length
        check(columns===(innerWidth>=1080?2:1),'GALLERY_COLUMNS')
        check(!!$('#cards .entry:has([data-badge="核心"]) [data-badge="已置顶"] .icon'),'PIN_CORE')
    }
    if(view==='live'){
        await until(()=>!!$('#log .assistant')&&!!$('#events .monologue'),'live-dom')
        check(document.querySelectorAll('#events .memory').length===3&&!!$('#events svg path'),'TREE')
        check($('#events .memory p').textContent!.includes('昨天')&&$('#events .omitted p').textContent!.includes('刚想起过'),'RECALL')
        check($('#events .wait summary').innerText.includes('× 3')&&$('#events .wait summary').innerText.includes('2 分 21 秒'),'WAIT_GROUP')
        if(narrow) check($('.model-chip').clientWidth>0&&!!$('.model-chip').title,'MODEL_PILL')
        check(getComputedStyle($('.conversation')).backdropFilter.includes('blur')&&$('#build').textContent?.includes(version)===true,'OBSERVATORY')
        const wait=$('#events .wait') as HTMLDetailsElement
        wait.querySelector('summary')!.click()
        check(wait.open&&wait.innerText.includes('3　'),'WAIT_DETAILS')
        wait.querySelector('summary')!.click()
        const checks=()=>document.querySelectorAll('#events .event.check').length
        const day=$('#events .timeline.archive'),silent=$('#events .timeline.silent')
        check(day?.getAttribute('aria-expanded')==='false'&&!!silent&&checks()===0,'LAZY_DAY')
        day.click()
        check(checks()===1,'DAY_OPEN')
        silent.click()
        check(checks()===3,'SILENT_OPEN')
        silent.click()
        day.click()
        check($('#quotaText').innerText.includes('上下文'),'QUOTA')
        $('#toggleActivity').click()
        await until(()=>$('#activity').inert,'hide-activity')
        const finishLayout=()=>$('.workspace').getAnimations().forEach(a=>a.finish())
        finishLayout()
        check($('.conversation').clientWidth>=$('.workspace').clientWidth-3,'CHAT_WIDTH '+$('.conversation').clientWidth+'/'+$('.workspace').clientWidth)
        $('#toggleActivity').click()
        await until(()=>!$('#activity').inert,'show-activity')
        finishLayout()
        for(const level of ['minimal','detailed','standard']){
            $('button[data-level="'+level+'"]').click()
            await until(()=>$('#activity').dataset.level===level,'level-'+level)
            check(level==='detailed'?checks()===2:checks()===0,'CHECK_DENSITY')
            if(level==='minimal') check(!$('#events .branch')&&!!$('#events .monologue[open]'),'MINIMAL')
            if(level==='detailed') check(!document.querySelector('.signal:not([open])'),'EXPAND')
            if(level==='standard') check(!$('#events .signal[open]'),'COLLAPSE')
        }
        $('#events .monologue summary').click()
        $('#backgroundToggle').click()
        for(const mode of ['cover','contain','ambient']){
            $('#backgroundTools [data-fit="'+mode+'"]').click()
            check(document.querySelectorAll('.fit [data-fit="'+mode+'"][aria-pressed=true]').length===2,'FIT_SYNC')
            check(!!$('#levels [data-level=standard][aria-pressed=true]'),'TRACE_SELECTION')
            check($('#backgroundSettings .position').hidden===(mode!=='cover'),'POSITION')
            check(getComputedStyle($('.chatBody'),'::before').backgroundSize===(mode==='cover'?'cover':'contain'),'FIT')
        }
        await pause(20)
        if(theme==='navy'&&!narrow&&$('#log').classList.contains('hasBg')){
            $('#backgroundToolsclearBg').click()
            await until(()=>!$('#log').classList.contains('hasBg'),'clear-wallpaper')
        }
        $('#backgroundToggle').click()
        check($('#editYue img').clientWidth===54&&$('#log .mini img').clientWidth===36,'AVATAR_SIZE')
    }
    const scroll=root.querySelector<HTMLElement>('.scroll')
    if(scroll) scroll.scrollTop=0
    check(document.querySelectorAll('nav .selected').length===1&&document.querySelectorAll('nav .is-active').length===1&&
        !!$('nav .selected.is-active[aria-current=page][data-view="'+view+'"]'),'NAVIGATION')
    check(document.querySelectorAll('main>section:not([hidden])').length===1&&!root.hidden,'VIEW')
    check(!document.body.innerText.includes('SYNTHETIC_PRIVATE_ONLY'),'PRIVATE_VISIBLE')
    check(!document.querySelector('input[type=checkbox]:not([role=switch])'),'SWITCHES')
    const color=getComputedStyle(document.documentElement).backgroundColor
    check(color===({navy:'rgb(5, 10, 20)',dark:'rgb(11, 12, 16)',light:'rgb(238, 244, 248)'} as Record<string,string>)[theme],'THEME_PALETTE')
    const luminance=(rgb:string)=>rgb.match(/\d+/g)!.slice(0,3).reduce((sum,v,i)=>{
        const c=Number(v)/255
        return sum+[.2126,.7152,.0722][i]!*(c<=.04045?c/12.92:((c+.055)/1.055)**2.4)
    },0)
    const contrast=(a:string,b:string)=>{
        const x=luminance(a)+.05,y=luminance(b)+.05
        return Math.max(x/y,y/x)
    }
    check(contrast(getComputedStyle($('nav .selected')).color,color)>=4.5,'NAV_CONTRAST')
    check(contrast(getComputedStyle(root).color,color)>=7,'INK_CONTRAST')
    const problems:string[]=[]
    const visible=Array.from(document.querySelectorAll<HTMLElement>('aside,section:not([hidden]),section:not([hidden]) .scroll,.workspace,#log,#events,article,.entry,.panelTitle,.stats,.companion,.card-head,.row,.overview,.fields,.segments,.theme-dock,.nav-item,button,summary'))
    for(const el of visible){
        if(!el.clientWidth||el.hidden||el.closest('[hidden]')) continue
        if(el.scrollWidth-el.clientWidth>2) problems.push((el.id||el.className||el.tagName)+'+'+(el.scrollWidth-el.clientWidth))
    }
    const area=$('.titlebar').getBoundingClientRect()
    check(area.height>=36&&getComputedStyle($('.titlebar')).getPropertyValue('-webkit-app-region')==='drag','DRAG')
    check(getComputedStyle($('nav button')).getPropertyValue('-webkit-app-region')==='no-drag','CLICK')
    check(!narrow||innerWidth<800,'COMPACT_WIDTH')
    return {view,theme,width:innerWidth,height:innerHeight,color,problems,scale:devicePixelRatio}
}
async function controls(){
    const $=(selector:string)=>document.querySelector<HTMLElement>(selector)!
    const pause=()=>new Promise<void>(resolve=>setTimeout(resolve,100))
    const check=(ok:boolean,what:string)=>{if(!ok) throw Error('CONTROLS_'+what)}
    $('#fetchModels').click()
    await pause()
    const modal=$('#picker') as HTMLDialogElement
    const box=modal.getBoundingClientRect()
    check(modal.open&&Math.abs(box.left+box.width/2-innerWidth/2)<2&&Math.abs(box.top+box.height/2-innerHeight/2)<2,'MODAL')
    check(!!$('#modelList [aria-pressed=true][value="deepseek-v4.1-flash"]'),'CURRENT')
    const search=$('#searchModel') as HTMLInputElement
    search.value='VISION'
    search.dispatchEvent(new Event('input'))
    check(document.querySelectorAll('#modelList button').length===1,'FILTER')
    $('#modelList button').click()
    $('#chooseModel').click()
    check(!modal.open&&($('#modelId') as HTMLInputElement).value==='demo-vision','SELECT')
    for(const k of ['250','500','120']){
        $('[data-k="'+k+'"]').click()
        check(!!$('[data-k="'+k+'"][aria-pressed=true]')&&document.querySelectorAll('[data-k][aria-pressed=true]').length===1,'LIMIT')
    }
    const web=$('#webSearch') as HTMLInputElement
    const old=web.checked
    for(const expected of [!old,old]){
        web.click()
        await pause()
        check(web.checked===expected&&(await window.yue.getSettings()).webSearchEnabled===expected,'SEARCH_SWITCH')
    }
    $('nav [data-view=brain]').click()
    await pause()
    for(const state of ['superseded','retired','disputed','active']){
        $('[data-state="'+state+'"]').click()
        check(!!$('[data-state="'+state+'"][aria-pressed=true]')&&document.querySelectorAll('#filter [aria-pressed=true]').length===1,'CARDS')
    }
    const waitFor=async(test:()=>boolean,label:string)=>{
        for(let i=0;i<30;i++){if(test()) return;await pause()}
        throw Error('CONTROLS_'+label)
    }
    const action=(text:string)=>Array.from(document.querySelectorAll<HTMLButtonElement>('#cards button')).find(b=>b.textContent===text)
    $('[data-state=disputed]').click()
    await waitFor(()=>!!action('采纳这条新记忆'),'REVIEW')
    check($('#disputedCount').textContent==='1'&&$('#cards').textContent.includes('傍晚')&&!!action('保留旧的'),'COMPARE')
    action('采纳这条新记忆')!.click()
    await waitFor(()=>!$('#disputedCount').textContent,'ADOPT')
    $('[data-state=active]').click()
    await waitFor(()=>!!action('撤销这次更新'),'REPLACEMENT')
    action('撤销这次更新')!.click()
    await waitFor(()=>!action('撤销这次更新')&&$('#cards').textContent.includes('傍晚'),'UNDO')
    $('#private').click()
    check(!$('#unlock').hidden&&!$('#entries').textContent.includes('SYNTHETIC_PRIVATE_ONLY'),'LOCKED')
    $('#unlock').click()
    await pause()
    check($('#entries').textContent.includes('SYNTHETIC_PRIVATE_ONLY'),'UNLOCK')
    window.dispatchEvent(new Event('blur'))
    check(!$('#entries').textContent&&!$('#unlock').hidden,'RELOCK')
    $('#public').click()
    await pause()
    check(!document.body.textContent.includes('SYNTHETIC_PRIVATE_ONLY'),'PRIVACY')
    return true
}
export async function captureViews(win:BrowserWindow,dir:string,progress:(stage:import('../compression/compact.js').CompactStage)=>void){
    const wc=win.webContents
    const original=win.getBounds()
    win.setContentSize(1280,860)
    const views=['live','qq','brain','usage','settings','map']
    const audit:Awaited<ReturnType<typeof navigate>>[]=[]
    const visit=async(view:string,theme='navy',narrow=false)=>{
        const item=await wc.executeJavaScript('('+navigate.toString()+')('+JSON.stringify(view)+','+JSON.stringify(theme)+','+narrow+','+JSON.stringify(changelog[0]!.version)+')')
        audit.push(item)
    }
    for(const name of ['live-light',...views,'settings-dark']){
        const [view,theme]=name.split('-')
        await visit(view!,theme)
        await capture(name)
        if(view==='brain'){
            await wc.executeJavaScript("document.querySelector('[data-state=upcoming]').click()")
            await capture('upcoming')
        }
    }
    async function capture(name:string){
        // Hidden windows may suspend compositor animations mid-fade.
        await wc.executeJavaScript(`(async()=>{
            for(let i=0;i<45&&!document.getElementById('toast').hidden;i++)
                await new Promise(resolve=>setTimeout(resolve,100))
            for(const animation of document.getAnimations())
                if(animation.effect.getComputedTiming().endTime!==Infinity) animation.finish()
        })()`)
        // A hidden Windows surface may be pending its first compositor frame.
        let picture:Electron.NativeImage|undefined
        for(let attempt=0;attempt<5;attempt++){
            try{
                await wc.capturePage()
                wc.invalidate()
                await new Promise(resolve=>setTimeout(resolve,460))
                picture=await wc.capturePage()
                if(!picture.isEmpty()) break
            }catch(e){
                if(attempt===4) throw Error(name+' capture: '+String(e))
                wc.invalidate()
                await new Promise(resolve=>setTimeout(resolve,300))
            }
        }
        if(!picture||picture.isEmpty()) throw Error('EMPTY_SCREENSHOT')
        writeFileSync(join(dir,name+'.png'),picture.toPNG())
    }
    win.setContentSize(1440,900)
    for(const theme of ['navy','dark','light']){
        for(const view of views) await visit(view,theme)
    }
    await visit('brain','dark')
    await visit('brain','light')
    await visit('qq','dark')
    await visit('qq','light')
    await visit('live','dark')
    await capture('live-dark')
    await visit('settings','light')
    const tested=await wc.executeJavaScript('('+controls.toString()+')()')
    win.setContentSize(680,680)
    for(const view of views){
        await visit(view,'navy',true)
        if(view==='live') await capture('live-680')
        if(view==='brain'){
            await wc.executeJavaScript("document.querySelector('[data-state=upcoming]').click()")
            await capture('upcoming-empty')
        }
    }
    for(const theme of ['dark','light']){
        for(const view of views) await visit(view,theme,true)
    }
    // Exercise the real live IPC and quota refresh in the narrow dock.
    for(const theme of ['navy','dark','light']){
        await visit('live',theme,true)
        for(const active of [true,false]){
            progress(active?{phase:'extracting',step:1,totalSteps:3}:{phase:'done',beforeTokens:113000,afterTokens:40200})
            const ok=await wc.executeJavaScript(`(async()=>{
                const quota=document.getElementById('quota'),text=document.getElementById('quotaText')
                for(let i=0;i<60;i++){
                    if(quota.classList.contains('compacting')===${active}&&
                        (${active}?text.innerText==='整理记忆 1/3 · 提取事实'&&quota.title.includes('提取事实 (1/3)'):text.innerText.startsWith('上下文 ')))
                        return quota.scrollWidth<=quota.clientWidth+1&&text.getClientRects().length===1&&quota.getBoundingClientRect().right<=innerWidth
                    await new Promise(resolve=>setTimeout(resolve,25))
                }
                return false
            })()`)
            if(!ok) throw Error('QUOTA_LIVE '+theme+' '+active)
        }
    }
    win.setBounds(original)
    writeFileSync(join(dir,'layout.json'),JSON.stringify({tested,audit},null,2))
    const failures=audit.filter(v=>v.problems.length)
    if(failures.length) throw Error('LAYOUT '+JSON.stringify(failures))
}
