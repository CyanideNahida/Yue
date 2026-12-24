import type {Slot} from './config.js'
import type {UpdateResult} from './updater.js'
import type {DesktopService} from './service.js'
// Main and preload explicitly whitelist each service command, including fetchModels and launchCompanion.
export type MemoryCard=ReturnType<DesktopService['listCards']>[number]
export type BrainMap=ReturnType<DesktopService['getBrainMap']>
export type QqLive=ReturnType<DesktopService['getQqLive']>
export type LiveActivity=QqLive['activities'][number]
export type LiveCompaction={
    active:boolean;phase:import('../compression/compact.js').CompactStage['phase']
    label:string;step?:number;totalSteps?:number;startedAt:number
}
export type QqContext=QqLive['context']
export type DesktopApi={exportPack:()=>Promise<string|null>;restorePack:()=>Promise<string|null>;loginSettings:(enabled?:boolean)=>Promise<{enabled:boolean;build:string;smoke:boolean}>
    pickCustomMedia:(slot:Slot)=>Promise<string|null>
    checkUpdate:()=>Promise<UpdateResult>
    installUpdate:()=>Promise<UpdateResult>
}&{
    [K in Exclude<keyof DesktopService,'exportPack'|'restorePack'|'suspendQq'|'close'|'pickCustomMedia'|'mediaResponse'>]:(...args:Parameters<DesktopService[K]>)=>Promise<Awaited<ReturnType<DesktopService[K]>>>
}
declare global {interface Window {yue:DesktopApi}}
