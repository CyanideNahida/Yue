import {ipcCode} from './errors.js'
import {captureViews} from './smoke-ui.js'
import {Shutdown,cleanupStaleUpdates,checkUpdate,installUpdate,type UpdateResult} from './updater.js'
import {safeStorage,protocol,app,BrowserWindow,ipcMain,Menu,Tray,nativeImage,dialog} from 'electron'
import {join,resolve,dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {copyFileSync,existsSync,mkdirSync,writeFileSync,mkdtempSync} from 'node:fs'
import {mediaKey,type Slot,dataDirectory,type Config} from './config.js'
import {DesktopService} from './service.js'
import type {DesktopApi} from './api.js'
import {probeSqlite} from '../db/probe.js'

protocol.registerSchemesAsPrivileged([{scheme:'yue-media',privileges:{standard:true,secure:true}}])
const flags=process.argv
function option(key:string){
    const i=flags.indexOf(key)
    return i<0?undefined:flags[i+1]
}
const smoke=flags.includes('--smoke-test')
const out=resolve(option('--smoke-out')||'smoke.json')
if(smoke) mkdirSync(dirname(out),{recursive:true})
const dir=dataDirectory(option('--data-dir')||(smoke?mkdtempSync(join(dirname(out),'smoke-')):undefined))
const page=join(import.meta.dirname,'renderer','index.html')
const errors:string[]=[]
let win:BrowserWindow,tray:Tray|undefined,service:DesktopService
const lifecycle=new Shutdown()
const closeService=()=>lifecycle.closeService(async()=>{await service?.close()})
const profile=join(dir,'electron')
mkdirSync(profile,{recursive:true})
app.setPath('userData',profile)
app.setPath('sessionData',profile)

const overlays={
    navy:{color:'#050a14',symbolColor:'#C4D5ED',height:36},
    dark:{color:'#0b0c10',symbolColor:'#E5E2DC',height:36},
    light:{color:'#eef4f8',symbolColor:'#354544',height:36}
} satisfies Record<Config['theme'],Electron.TitleBarOverlayOptions>
function syncChrome(theme:Config['theme']){
    if(!win||win.isDestroyed()) return
    win.setBackgroundColor(overlays[theme].color)
    if(process.platform==='win32') win.setTitleBarOverlay(overlays[theme])
}

function icon(){
    return nativeImage.createFromPath(join(app.getAppPath(),'assets','icon.png'))
}
function show(){
    if(!win||win.isDestroyed()) return
    if(win.isMinimized()) win.restore()
    win.show()
    win.focus()
}
function quit(){
    if(!lifecycle.quit()) return
    tray?.destroy()
    void closeService().then(()=>{lifecycle.state='closed';app.quit()},()=>{lifecycle.state='closed';app.exit(1)})
}
function register(){
    const s=service
    function emit(kind:string,value:string){
        if(!win.isDestroyed()) win.webContents.send('yue:stream',kind,value)
    }
    const updateDir=()=>s.getSettings().updateDir||process.env.YUE_UPDATE_DIR?.trim()||''
    let offer:Extract<UpdateResult,{status:'available'}>|undefined
    const handlers={
        cachedImage:(sha:string)=>s.cachedImage(sha),
        clearCustomMedia:(slot:Slot)=>s.clearCustomMedia(slot),
        pickCustomMedia:async(slot:Slot)=>{
            mediaKey(slot)
            const {canceled,filePaths}=await dialog.showOpenDialog(win,{properties:['openFile'],
                filters:[{name:'图片',extensions:['png','jpg','jpeg','webp','gif','bmp','avif']}]})
            return canceled||!filePaths[0]?null:s.pickCustomMedia(slot,filePaths[0])
        },
        getChangelog:()=>s.getChangelog(),
        checkUpdate:async():Promise<UpdateResult>=>{
            if(smoke) return {status:'unconfigured',message:'未设置更新目录'}
            const result=await checkUpdate(app.getVersion(),updateDir())
            offer=result.status==='available'?result:undefined
            return result
        },
        installUpdate:async():Promise<UpdateResult>=>{
            if(smoke) return {status:'error',message:'测试时不会安装更新。'}
            if(!lifecycle.prepare()) return {status:'cancelled',message:'已有更新正在准备。'}
            try{
                const source=updateDir()
                const expected=offer??await checkUpdate(app.getVersion(),source)
                if(expected.status!=='available') return expected
                if(!process.env.PORTABLE_EXECUTABLE_FILE){
                    const choice=await dialog.showMessageBox(win,{type:'question',buttons:['一键更新并重启','取消'],cancelId:1,defaultId:1,
                        message:'更新到 v'+expected.version+'？',detail:'更新前会先暂停 QQ 回复，安全保存并关闭数据库（不会丢失记忆），完成后自动重新打开新版。\n请确认更新包来自可信目录。\n'+source})
                    if(choice.response!==0) return {status:'cancelled',message:'已取消更新'}
                }
                const result=await installUpdate(app.getVersion(),source,{expected,
                    shadow:async()=>{
                        lifecycle.handoff()
                        tray?.destroy()
                        await s.suspendQq()
                    },
                    close:closeService,exit:()=>{lifecycle.state='closed';app.exit(0)}})
                if(lifecycle.state==='update-closing'&&result.status!=='installing'){
                    await closeService().catch(()=>{})
                    lifecycle.state='closed'
                    dialog.showErrorBox('更新未完成',result.message)
                    app.exit(1)
                }
                return result
            }finally{lifecycle.cancel()}
        },
        loginSettings:(enabled?:boolean)=>{
            const args=app.isPackaged?['--hidden']:[app.getAppPath(),'--hidden']
            const path=process.env.PORTABLE_EXECUTABLE_FILE||process.execPath
            const opts={path,args}
            if(enabled!==undefined&&(typeof enabled!=='boolean'||smoke)) throw Error('DENIED')
            try{
                if(enabled!==undefined) app.setLoginItemSettings({...opts,openAtLogin:enabled})
                const status=smoke?null:app.getLoginItemSettings(opts)
                const active=!!(status?.openAtLogin||status?.executableWillLaunchAtLogin)
                if(enabled===true&&!active||enabled===false&&status?.openAtLogin) throw Error()
                return {enabled:enabled??active,build:'v'+app.getVersion(),smoke}
            }catch{throw Error('LOGIN_SETTING_FAILED')}
        },
        launchCompanion:()=>s.launchCompanion(),
        fetchModels:smoke?async()=>['deepseek-v4.1-flash','demo-vision','demo-text']:s.fetchModels.bind(s),
        getBrainMap:()=>s.getBrainMap(),getQqLive:()=>s.getQqLive(),getQqStatus:()=>s.getQqStatus(),updateQqConfig:s.updateQqConfig.bind(s),discoverSnowLuma:s.discoverSnowLuma.bind(s),
        setQqMode:s.setQqMode.bind(s),testSnowLuma:()=>s.testSnowLuma(),listDeliveries:s.listDeliveries.bind(s),retryDelivery:s.retryDelivery.bind(s),
        getState:()=>s.getState(),getDoctor:()=>s.getDoctor(),getSettings:()=>s.getSettings(),
        updateSettings:async(p:Parameters<typeof s.updateSettings>[0])=>{
            if(Object.hasOwn(p,'dbPath')) throw Error('INVALID_CONFIG')
            const settings=await s.updateSettings(p)
            if(p.theme) syncChrome(settings.theme)
            return settings
        },
        testConnection:()=>s.testConnection(),getHistory:s.getHistory.bind(s),
        sendChat:(text:string)=>s.sendChat({text,onDelta:v=>emit('text',v),onReasoning:v=>emit('reason',v)}),
        abortChat:()=>s.abortChat(),inspectBrain:()=>s.inspectBrain(),triggerCompact:()=>s.triggerCompact(),
        refreshHandoff:()=>s.refreshHandoff(),runReflection:()=>s.runReflection(),
        searchMemory:s.searchMemory.bind(s),listCards:s.listCards.bind(s),completeCommitment:s.completeCommitment.bind(s),
        disputedCount:s.disputedCount.bind(s),resolveDisputedCard:s.resolveDisputedCard.bind(s),undoSupersedeCard:s.undoSupersedeCard.bind(s),
        setCardPinned:s.setCardPinned.bind(s),
        exportPack:async()=>{
            const {filePath}=await dialog.showSaveDialog(win,{title:'保存换机包',defaultPath:'玥的记忆.yuepack',filters:[{name:'玥的换机包',extensions:['yuepack']}]})
            return filePath?s.exportPack(filePath):null
        },
        restorePack:async()=>{
            const {filePaths}=await dialog.showOpenDialog(win,{title:'选择自己的换机包',properties:['openFile'],filters:[{name:'玥的换机包',extensions:['yuepack']}]})
            if(!filePaths[0]) return null
            const {response}=await dialog.showMessageBox(win,{type:'warning',message:'要用这个换机包替换本机的聊天、公开日记和记忆卡吗？',
                detail:'只选择自己保存的文件。会先备份本机记忆，保留私人日记和连接密钥。恢复后 QQ 暂停回复。',buttons:['取消','备份并恢复'],defaultId:0,cancelId:0})
            if(response!==1) return null
            const backup=await s.restorePack(filePaths[0])
            syncChrome(s.getSettings().theme)
            return backup
        },
        listDiary:s.listDiary.bind(s),getUsage:s.getUsage.bind(s),backupNow:()=>s.backupNow(),importLegacy:s.importLegacy.bind(s)
    } satisfies Record<keyof DesktopApi,Function>
    for(const [name,fn] of Object.entries(handlers)){
        ipcMain.handle('yue:'+name,async(event,...args)=>{
            if(win.isDestroyed()||event.sender.isDestroyed()||smoke&&done) return
            if(lifecycle.quitting) throw Error('CLOSING')
            if(event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame||
                event.senderFrame.url!==pathToFileURL(page).href) throw Error('DENIED')
            try{return await Reflect.apply(fn,null,args)}
            catch(e){throw Error(ipcCode(e))}
        })
    }
}
function wcRefresh(){
    if(!lifecycle.quitting&&!win.isDestroyed()) win.webContents.send('yue:refresh')
}
function setupTray(){
    tray=new Tray(icon().resize({width:24}))
    tray.setToolTip('玥 · Yue')
    tray.on('click',show)
    const action=(fn:()=>Promise<string>)=>()=>void fn().then(message=>dialog.showMessageBox({message})).catch(()=>dialog.showErrorBox('玥','操作失败，请检查设置'))
    tray.setContextMenu(Menu.buildFromTemplate([
        {label:'打开 玥',click:show},
        {label:'暂停回 QQ（临时静音）',click:()=>void service.setQqMode('shadow').then(wcRefresh)},
        {label:'整理一次记忆',click:action(async()=>{
            const r=await service.triggerCompact()
            wcRefresh()
            return r.changed?'记忆已整理':'聊天记录还很短，暂时不用整理'
        })},
        {label:'备份全部记忆',click:action(async()=>(await service.backupNow()).path)},
        {type:'separator'},{label:'彻底退出',click:quit}
    ]))
}
async function exercise(){
    const y=window.yue
    const preview=new Image()
    preview.src='yue-media://custom/avatar-yue?v=1'
    await preview.decode()
    if(preview.naturalWidth!==512) throw Error('MEDIA_PROTOCOL')
    const doctor=await y.getDoctor(),brain=await y.inspectBrain()
    let stream='',reasoning=''
    const turns=[]
    for(let i=0;i<6;i++) turns.push(await y.sendChat({text:'你好，玥 '+i,onDelta:x=>stream+=x,onReasoning:x=>reasoning+=x}))
    const live=await y.getQqLive()
    const uiReply=Array.from(document.querySelectorAll('#log .assistant .bubble')).at(-1)?.textContent
    const receiptVisible=document.querySelectorAll('#events .round .idea,#events .round .operation').length===6&&!!document.querySelector('#events .round .monologue p')&&!!document.querySelector('#live:not([hidden]) #log .assistant small')?.textContent?.includes('已送达')&&
        !document.querySelector('textarea')&&live.messages.length===8&&document.querySelectorAll('#log .group').length===4&&document.querySelectorAll('#log .bubble').length===8
    const selector=document.querySelector<HTMLSelectElement>('#provider')!
    const secret=document.querySelector<HTMLInputElement>('#key')!
    secret.value='temporary'
    selector.value='deepseek'
    selector.dispatchEvent(new Event('change'))
    if(secret.value||!secret.placeholder.includes('尚未填写')||!document.querySelector('#effort option[value="max"]')) throw Error('PROFILE_SWITCH')
    selector.value='mock'
    selector.dispatchEvent(new Event('change'))
    await y.sendChat({text:'玥，今晚一起去海边散步吧。'})
    const compression=await y.triggerCompact(),usage=await y.getUsage(),backup=await y.backupNow()
    const history=await y.getHistory()
    const isolated=typeof require==='undefined'&&typeof process==='undefined'&&!('apiKey' in await y.getSettings())
    window.dispatchEvent(new Event('yue-refresh'))
    document.querySelector<HTMLButtonElement>('[data-view="qq"]')!.click()
    await new Promise(resolve=>setTimeout(resolve,250))
    const qq=await y.getQqStatus(),cfg=(await y.getSettings()).qq
    const updateSafe=(await y.checkUpdate()).status==='unconfigured'&&(await y.installUpdate()).status==='error'&&
        document.querySelector<HTMLButtonElement>('#installUpdate')?.disabled===true&&
        !!document.querySelector('#settings .scroll details:not([open]) #paths')&&
        document.querySelector('#version')?.textContent==='当前版本 '+(await y.loginSettings()).build
    const qqSafe=document.querySelector('#badge')?.textContent==='QQ 未连接'&&!qq.connected&&
        !!document.querySelector('#active:not([hidden])')&&!!document.querySelector('#shadow[hidden]')&&
        !!document.querySelector('#advanced:not([open]) #locks')&&document.querySelectorAll('#rules .good').length===3&&
        document.querySelectorAll('#deliveries button').length===1&&brain.rules.length===3&&brain.rules.every(r=>r.sha?.length===12&&r.chars>0)&&
        typeof y.launchCompanion==='function'&&!!document.querySelector('button#launchCompanion:not([hidden])')&&
        cfg.qqntPath===''&&cfg.autoLaunchCompanion===false&&
        document.querySelector<HTMLInputElement>('#qqntPath')?.value===''&&
        document.querySelector<HTMLInputElement>('#autoLaunchCompanion')?.checked===false&&
        document.querySelectorAll('#deliveries .row').length===7&&!cfg.enabled&&!('wsToken' in cfg)&&!('httpToken' in cfg)&&qq.mode==='shadow'&&!qq.canSend&&
        document.querySelectorAll('#locks li.waiting').length===3&&document.querySelectorAll('#locks li').length===7&&document.querySelectorAll('#metrics .metric').length===8
    const passed=updateSafe&&qqSafe&&receiptVisible&&uiReply===live.messages.at(-1)?.text&&isolated&&doctor.fts5&&!!doctor.electron&&brain.revision===compression.oldRevision&&compression.changed&&
        compression.newRevision>compression.oldRevision&&compression.oldPrefixHash!==compression.newPrefixHash&&
        history.messages.length===14&&history.context.uncompressedTurns===6&&usage.calls===13&&backup.integrityCheck&&
        stream===turns.map(t=>t.reply).join('')&&!!reasoning&&!!document.querySelector('[data-ready]')
    return {passed,updateSafe,qqSafe,isolated,uiReply,receiptVisible,doctor,brain,turns,stream,reasoning,compression,usage,backup,history}
}
let done=false
function finish(result?:Awaited<ReturnType<typeof exercise>>){
    if(done) return
    done=true
    const probe=probeSqlite()
    const ok=!!result?.passed&&probe.fts5&&!errors.length
    mkdirSync(dirname(out),{recursive:true})
    writeFileSync(out,JSON.stringify({ok,probe,errors,...result},null,2))
    void closeService().finally(()=>app.exit(ok?0:1))
    if(!service) app.exit(1)
}
async function start(){
    const dataDir=smoke?mkdtempSync(join(dir,'mock-')):dir
    const dbPath=smoke?join(dataDir,'yue.db'):option('--db')
    if(smoke&&dbPath&&existsSync(join(dir,'synthetic.db'))) copyFileSync(join(dir,'synthetic.db'),dbPath)
    if(!smoke) void cleanupStaleUpdates()
    const codec=safeStorage.isEncryptionAvailable()?{
        encrypt:(plain:string)=>safeStorage.encryptString(plain).toString('base64'),
        decrypt:(cipher:string)=>safeStorage.decryptString(Buffer.from(cipher,'base64'))
    }:undefined
    service=new DesktopService({dataDir,smoke,codec,requireEncryption:!smoke,onLive:e=>{
        if(lifecycle.quitting) return
        if(win&&!win.isDestroyed()) win.webContents.send('yue:qq-live',e)
        if(win&&(e.kind==='active'||e.kind==='shadow')) wcRefresh()
    },...(dbPath?{dbPath}:{})})
    if(smoke){
        await service.pickCustomMedia('chat-bg',join(app.getAppPath(),'assets','icon.png'))
        await service.pickCustomMedia('avatar-yue',join(app.getAppPath(),'assets','icon.png'))
        await service.updateSettings({provider:'opencode-go',apiKey:'demo'})
        await service.updateSettings({provider:'mock',keepRecentTurns:6})
        await service.updateQqConfig({ownerQQ:'10001',allowPrivate:['10001'],confirmOwnerReset:true})
    }
    protocol.handle('yue-media',req=>service.mediaResponse(req.url,req.method))
    register()
    const overlay=overlays[service.getSettings().theme]
    win=new BrowserWindow({width:1240,height:850,minWidth:660,minHeight:650,show:false,backgroundColor:overlay.color,icon:icon(),
        ...(process.platform==='win32'?{titleBarStyle:'hidden' as const,titleBarOverlay:overlay}:{}),
        autoHideMenuBar:true,webPreferences:{backgroundThrottling:!smoke,nodeIntegration:false,contextIsolation:true,sandbox:true,preload:join(import.meta.dirname,'preload.cjs')}})
    const wc=win.webContents
    wc.setWindowOpenHandler(()=>({action:'deny'}))
    wc.on('will-navigate',e=>e.preventDefault())
    wc.session.setPermissionRequestHandler((_w,_p,cb)=>cb(false))
    if(smoke){
        wc.on('console-message',d=>{if(d.level==='error') errors.push(d.message)})
        wc.on('did-fail-load',(_,code)=>errors.push('did-fail-load '+code))
        wc.on('render-process-gone',(_,d)=>{errors.push('render-process-gone '+d.reason);finish()})
        wc.on('preload-error',()=>errors.push('preload-error'))
    }else{
        setupTray()
        win.on('close',e=>{
            if(lifecycle.quitting) return
            e.preventDefault()
            if(service.getSettings().minimizeToTray) win.hide()
            else quit()
        })
    }
    await win.loadFile(page)
    if(smoke){
        const result=await wc.executeJavaScript('('+exercise.toString()+')()')
        if(flags.includes('--screenshots')) await captureViews(win,dirname(out),stage=>service['qq'].compactProgress(stage))
        finish(result)
    }
    else if(!flags.includes('--hidden')){
        await wc.executeJavaScript("new Promise(done=>requestAnimationFrame(()=>done(true)))")
        show()
    }
}
if(!app.requestSingleInstanceLock()){
    if(smoke){errors.push('INSTANCE_BUSY');finish()}
    else app.exit(0)
}
else if(flags.includes('--quit')) app.quit()
else{
    app.on('second-instance',(_,args)=>args.includes('--quit')?quit():show())
    app.on('before-quit',e=>{if(lifecycle.state!=='closed'&&!smoke){e.preventDefault();quit()}})
    if(smoke) setTimeout(()=>{errors.push('timeout');finish()},60000)
    void app.whenReady().then(start).catch(e=>{
        if(smoke){errors.push(String(e));finish()}
        else{dialog.showErrorBox('玥',ipcCode(e)==='SECRET_LOCKED'?'无法解锁密钥。请确认使用原来的系统账户，配置文件已保留。':'启动失败，请检查本机配置和数据库路径');quit()}
    })
}
