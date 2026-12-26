import {createHash} from 'node:crypto'
import {createReadStream,constants} from 'node:fs'
import {readdir,rmdir,unlink,copyFile,lstat,mkdtemp,readFile,realpath,rm} from 'node:fs/promises'
import {isAbsolute,join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {spawn} from 'node:child_process'
import {once} from 'node:events'

import {mergeChanges,type Change} from './changelog.js'
type Manifest={version:string;installer:string;sha256:string;size:number;releasedAt:string;notes:string[]}
export type UpdateResult={changelog?:Change[]}&({status:'error'|'unconfigured'|'up-to-date'|'portable'|'installing'|'cancelled';message:string}
    |({status:'available';message:string}&Manifest))

function parse(version:string){
    const m=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\w-]+(?:\.[\w-]+)*))?(?:\+[\w-]+(?:\.[\w-]+)*)?$/.exec(version)
    const pre=m?.[4]?.split('.')
    if(!m||version.includes('_')||pre?.some(x=>/^0\d+$/.test(x))) throw Error('版本号格式不正确')
    return {core:m.slice(1,4),pre}
}
function compareId(a:string,b:string){
    const x=/^\d+$/.test(a),y=/^\d+$/.test(b)
    if(x!==y) return x?-1:1
    if(x&&a.length!==b.length) return Math.sign(a.length-b.length)
    return a===b?0:a<b?-1:1
}
export function compareVersions(a:string,b:string){
    const x=parse(a),y=parse(b)
    for(let i=0;i<3;i++){
        const diff=compareId(x.core[i]!,y.core[i]!)
        if(diff) return diff
    }
    if(!x.pre||!y.pre) return Number(!x.pre)-Number(!y.pre)
    for(let i=0;i<Math.min(x.pre.length,y.pre.length);i++){
        const diff=compareId(x.pre[i]!,y.pre[i]!)
        if(diff) return diff
    }
    return Math.sign(x.pre.length-y.pre.length)
}

async function verify(file:string,m:Manifest){
    const stat=await lstat(file)
    if(!stat.isFile()||stat.size!==m.size) return false
    const hash=createHash('sha256')
    for await(const chunk of createReadStream(file)) hash.update(chunk)
    return hash.digest('hex')===m.sha256
}
const invalid:UpdateResult={status:'error',message:'更新包校验失败，请重新获取完整的更新包。'}
export async function checkUpdate(currentVersion:string,updateDir:string):Promise<UpdateResult>{
    if(!updateDir) return {status:'unconfigured',message:'未设置更新目录，请在下方选择存放更新包的文件夹。'}
    try{
        if(!isAbsolute(updateDir)||/^[\\/]{2}/.test(updateDir)||updateDir.split(/[\\/]/).includes('..')||
            !(await lstat(updateDir)).isDirectory()||resolve(await realpath(updateDir)).toLowerCase()!==resolve(updateDir).toLowerCase())
            return {status:'error',message:'请填写本机文件夹的完整路径，不支持链接和网络路径。'}
        const path=join(updateDir,'update-manifest.json')
        const info=await lstat(path)
        if(!info.isFile()||info.size>65536) return invalid
        const m:Manifest=JSON.parse(await readFile(path,'utf8'))
        if(typeof m?.version!=='string'||m.version.length>200||typeof m.installer!=='string'||
            m.installer!=='Yue Setup '+m.version+'.exe'||/[\\/:]|\.\./.test(m.installer)||
            typeof m.sha256!=='string'||!/^[a-f0-9]{64}$/.test(m.sha256)||!Number.isSafeInteger(m.size)||m.size<=0||
            typeof m.releasedAt!=='string'||!Number.isFinite(Date.parse(m.releasedAt))||
            !Array.isArray(m.notes)||!m.notes.every(n=>typeof n==='string')) return invalid
        const newer=compareVersions(m.version,currentVersion)>0
        if(!await verify(join(updateDir,m.installer),m)) return invalid
        const extra=m.notes.length&&compareVersions(m.version,currentVersion)>=0?{changelog:mergeChanges(m)}:{}
        if(!newer) return {...extra,status:'up-to-date',message:'已是最新版'}
        return {...m,...extra,status:'available',message:'发现新版本 v'+m.version}
    }catch{return {status:'error',message:'无法读取更新清单或安装包，请检查目录和文件是否完整。'}}
}

async function startInstaller(file:string,args:string[],options:{shell:false;detached:true;stdio:'ignore'}){
    const child=spawn(file,args,options)
    await once(child,'spawn')
    return child
}
type Hooks={
    shadow:()=>Promise<unknown>
    close:()=>Promise<void>
    exit:()=>void
    start?:(...args:Parameters<typeof startInstaller>)=>Promise<{unref():void}>
    expected?:Manifest
}
export class Shutdown {
    state:'running'|'quit-requested'|'update-preparing'|'update-closing'|'closed'='running'
    private closing?:Promise<void>
    get quitting(){return this.state!=='running'&&this.state!=='update-preparing'}
    prepare(){
        if(this.state!=='running') return false
        this.state='update-preparing'
        return true
    }
    cancel(){if(this.state==='update-preparing') this.state='running'}
    quit(){
        if(this.quitting) return false
        this.state='quit-requested'
        return true
    }
    handoff(){
        if(this.state!=='update-preparing') throw Error('CLOSING')
        this.state='update-closing'
    }
    closeService(close:()=>Promise<void>){
        return this.closing??=Promise.resolve().then(close)
    }
}

export async function installUpdate(currentVersion:string,updateDir:string,hooks:Hooks):Promise<UpdateResult>{
    const m=await checkUpdate(currentVersion,updateDir)
    if(m.status!=='available') return m
    if(hooks.expected&&(m.version!==hooks.expected.version||m.sha256!==hooks.expected.sha256)) return invalid
    if(process.env.PORTABLE_EXECUTABLE_FILE) return {status:'portable',message:'你正在使用便携版，请退出后用新版便携文件替换原文件。'}
    // Keep the executable independent of changes in the release directory while shutting down.
    const staging=await mkdtemp(join(tmpdir(),'Yue-update-'))
    const file=join(staging,m.installer)
    let started=false
    try{
        await copyFile(join(updateDir,m.installer),file,constants.COPYFILE_EXCL)
        if(!await verify(file,m)) return invalid
        await hooks.shadow()
        await hooks.close()
        if(!await verify(file,m)) return invalid
        const child=await (hooks.start??startInstaller)(file,['/S','--updated','--force-run'],{shell:false,detached:true,stdio:'ignore'})
        started=true
        child.unref()
        const timer=setTimeout(()=>hooks.exit(),250)
        timer.unref()
        return {status:'installing',message:'已启动更新程序，软件即将自动关闭并在几秒后重启新版…'}
    }catch(error){
        if(error instanceof Error&&error.message==='CLOSING') return {status:'cancelled',message:'已取消更新'}
        return {status:'error',message:'无法启动更新，请重新打开玥并检查更新包。'}
    }
    finally{if(!started||hooks.start) await rm(staging,{recursive:true,force:true})}
}

export async function cleanupStaleUpdates(tempDir=tmpdir(),maxAgeMs=600000){
    try{
        for(const entry of await readdir(tempDir,{withFileTypes:true})){
            if(!entry.isDirectory()||!/^yue-update-[a-z0-9]{6}$/i.test(entry.name)) continue
            const dir=join(tempDir,entry.name)
            try{
                const stat=await lstat(dir)
                if(!stat.isDirectory()||stat.isSymbolicLink()||Date.now()-stat.mtimeMs<=maxAgeMs) continue
                const contents=await readdir(dir,{withFileTypes:true})
                if(contents.length>1) continue
                const file=contents[0]
                if(file){
                    if(!file.isFile()||!/^Yue Setup [0-9]+\.[0-9]+\.[0-9]+(?:[-+][a-z0-9.+-]+)?\.exe$/i.test(file.name)) continue
                    await unlink(join(dir,file.name))
                }
                await rmdir(dir)
            }catch{/* Locked or changed while scanning. */}
        }
    }catch{/* A temp directory may be unavailable. */}
}
