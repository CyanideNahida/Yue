import type {DesktopApi} from './api.js' with { 'resolution-mode':'import' }
const {contextBridge,ipcRenderer:ipc}=require('electron') as typeof import('electron')
const call=(name:keyof DesktopApi,...args:unknown[])=>ipc.invoke('yue:'+name,...args)
ipc.on('yue:refresh',()=>window.dispatchEvent(new Event('yue-refresh')))
ipc.on('yue:qq-live',(_,detail)=>window.dispatchEvent(new CustomEvent('yue-qq-live',{detail})))
let streaming=false
const api:DesktopApi={
    exportPack:()=>call('exportPack'),restorePack:()=>call('restorePack'),
    pickCustomMedia:slot=>call('pickCustomMedia',slot),
    clearCustomMedia:slot=>call('clearCustomMedia',slot),
    cachedImage:sha=>call('cachedImage',sha),
    getChangelog:()=>call('getChangelog'),checkUpdate:()=>call('checkUpdate'),installUpdate:()=>call('installUpdate'),
    loginSettings:enabled=>call('loginSettings',enabled),
    fetchModels:p=>call('fetchModels',p),getBrainMap:()=>call('getBrainMap'),getQqLive:()=>call('getQqLive'),getQqStatus:()=>call('getQqStatus'),updateQqConfig:p=>call('updateQqConfig',p),discoverSnowLuma:d=>call('discoverSnowLuma',d),
    launchCompanion:()=>call('launchCompanion'),
    setQqMode:m=>call('setQqMode',m),testSnowLuma:()=>call('testSnowLuma'),listDeliveries:n=>call('listDeliveries',n),retryDelivery:id=>call('retryDelivery',id),
    getState:()=>call('getState'),getDoctor:()=>call('getDoctor'),getSettings:()=>call('getSettings'),
    updateSettings:p=>call('updateSettings',p),testConnection:()=>call('testConnection'),
    getHistory:n=>call('getHistory',n),abortChat:()=>call('abortChat'),
    async sendChat({text,onDelta,onReasoning}){
        if(streaming) throw Error('WRITER_BUSY')
        streaming=true
        const receive=(_:unknown,kind:string,value:string)=>(kind==='text'?onDelta:onReasoning)?.(value)
        ipc.on('yue:stream',receive)
        try{return await call('sendChat',text)}
        finally{ipc.removeListener('yue:stream',receive);streaming=false}
    },
    inspectBrain:()=>call('inspectBrain'),triggerCompact:()=>call('triggerCompact'),
    refreshHandoff:()=>call('refreshHandoff'),runReflection:()=>call('runReflection'),
    searchMemory:q=>call('searchMemory',q),listCards:q=>call('listCards',q),completeCommitment:id=>call('completeCommitment',id),
    disputedCount:()=>call('disputedCount'),resolveDisputedCard:(id,a)=>call('resolveDisputedCard',id,a),
    undoSupersedeCard:id=>call('undoSupersedeCard',id),
    setCardPinned:(id,p)=>call('setCardPinned',id,p),listDiary:q=>call('listDiary',q),
    getUsage:q=>call('getUsage',q),backupNow:()=>call('backupNow'),importLegacy:q=>call('importLegacy',q)
}
contextBridge.exposeInMainWorld('yue',api)
