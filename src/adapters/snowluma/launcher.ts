import {execFile,spawn,type SpawnOptions} from 'node:child_process'
import {stat} from 'node:fs/promises'
import {createConnection} from 'node:net'
import {win32} from 'node:path'
import {promisify} from 'node:util'

function localPath(path:string){
    return /^[a-z]:[\\/]/i.test(path)&&!/[<>:"|?*\p{Cc}]/u.test(path.slice(2))&&
        path.slice(3).split(/[\\/]/).every(part=>part&&!/[. ]$/.test(part))
}
export function validExe(path:string){
    return localPath(path)&&/^.+\.exe$/i.test(win32.basename(path))
}
async function qqRunning(){
    const {stdout}=await promisify(execFile)('tasklist.exe',['/FI','IMAGENAME eq QQ.exe','/NH'],
        {windowsHide:true,shell:false,timeout:5000})
    return /^\s*QQ\.exe\s+\d+/im.test(stdout)
}
function listening(port:number){
    return new Promise<boolean>((resolve,reject)=>{
        const socket=createConnection({host:'127.0.0.1',port})
        socket.once('connect',()=>{socket.destroy();resolve(true)})
        socket.once('error',e=>{
            if((e as NodeJS.ErrnoException).code==='ECONNREFUSED') resolve(false)
            else reject(e)
        })
        socket.setTimeout(1500,()=>socket.destroy(Error('PORT_TIMEOUT')))
    })
}
type Status='missing'|'running'|'started'|'failed'
type Result={qqnt:Status;snowluma:Status}
type Options={qqntPath:string;snowlumaHomeDir:string;httpPort:number}
const native={
    qqRunning,listening,
    isFile:(path:string)=>stat(path).then(s=>s.isFile(),()=>false),
    spawn:(file:string,args:string[],opts:SpawnOptions)=>spawn(file,args,opts)
}
export function createLauncher(deps=native){
    // Keep track of live children even before their ports become ready.
    const live=new Set<keyof Result>()
    let pending:Promise<Result>|undefined
    async function start(name:keyof Result,file:string,args:string[],cwd?:string):Promise<Status>{
        return new Promise((resolve,reject)=>{
            const hidden=name==='snowluma'&&process.platform==='win32'
            const child=hidden?deps.spawn('powershell.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',
                "Start-Process -FilePath $env:YUE_SNOW_NODE -ArgumentList 'index.mjs' -WorkingDirectory $env:YUE_SNOW_DIR -WindowStyle Hidden -ErrorAction Stop"],
                {shell:false,detached:false,stdio:'ignore',windowsHide:true,env:{...process.env,YUE_SNOW_NODE:file,YUE_SNOW_DIR:cwd}}):
                deps.spawn(file,args,{shell:false,detached:true,stdio:'ignore',windowsHide:false,...(cwd?{cwd}:{})})
            child.once('error',reject)
            child.once('exit',code=>{
                if(!hidden){live.delete(name);return}
                if(code!==0){live.delete(name);resolve('failed');return}
                setTimeout(()=>live.delete(name),15000).unref()
                resolve('started')
            })
            child.once('spawn',()=>{
                if(hidden){live.add(name);return}
                live.add(name)
                child.unref()
                resolve('started')
            })
        })
    }
    async function qq(file:string):Promise<Status>{
        if(!validExe(file)||!await deps.isFile(file)) return 'missing'
        if(live.has('qqnt')||await deps.qqRunning()) return 'running'
        return start('qqnt',file,[])
    }
    async function snow(dir:string,port:number):Promise<Status>{
        if(!localPath(dir.replace(/[\\/]+$/,''))) return 'missing'
        const node=win32.join(dir,'node.exe')
        if(!await deps.isFile(node)||!await deps.isFile(win32.join(dir,'index.mjs'))) return 'missing'
        if(live.has('snowluma')||await deps.listening(5099)||await deps.listening(port)) return 'running'
        return start('snowluma',node,['index.mjs'],dir)
    }
    async function run(c:Options):Promise<Result>{
        const qqnt=await qq(c.qqntPath).catch(()=>'failed' as const)
        const snowluma=await snow(c.snowlumaHomeDir,c.httpPort).catch(()=>'failed' as const)
        return {qqnt,snowluma}
    }
    return (c:Options)=>pending??=run(c).finally(()=>{pending=undefined})
}
