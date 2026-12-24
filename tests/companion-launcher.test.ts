import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ChildProcess,type SpawnOptions} from 'node:child_process'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'
import {createLauncher} from '../src/adapters/snowluma/launcher.js'
import {DesktopService} from '../src/desktop/service.js'
import {patchQq,qqDefaults} from '../src/desktop/config.js'
import {temp} from './helpers.js'

const options={qqntPath:'Z:\\QQ NT\\QQ.exe',snowlumaHomeDir:'F:\\Snow Luma',httpPort:3456}
const node=options.snowlumaHomeDir+'\\node.exe'
function mock(running=false,port=0,missing='',fail=false){
    const calls:unknown[]=[],ports:number[]=[],released:string[]=[]
    const launch=createLauncher({
        isFile:async path=>!path.endsWith(missing||'.absent'),
        qqRunning:async()=>running,
        listening:async p=>{ports.push(p);return p===port},
        spawn:(file:string,args:string[],opts:SpawnOptions)=>{
            calls.push({file,args,opts})
            const child=new ChildProcess()
            child.unref=()=>{released.push(file)}
            queueMicrotask(()=>fail?child.emit('error',Error('denied')):(child.emit('spawn'),file==='powershell.exe'&&child.emit('exit',0)))
            return child
        }
    })
    return {launch,calls,ports,released}
}
test('detached launches coalesce and stay single during warmup',async()=>{
    const m=mock()
    const first=m.launch(options)
    assert.equal(first,m.launch(options))
    assert.deepEqual(await first,{qqnt:'started',snowluma:'started'})
    assert.deepEqual(await m.launch(options),{qqnt:'running',snowluma:'running'})
    const opts={shell:false,detached:true,stdio:'ignore'}
    assert.deepEqual(m.calls[0],{file:options.qqntPath,args:[],opts:{...opts,windowsHide:false}})
    const snow=m.calls[1] as {file:string;args:string[];opts:SpawnOptions}
    if(process.platform==='win32'){
        assert.equal(snow.file,'powershell.exe')
        assert.deepEqual(snow.args.slice(0,5),['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command'])
        assert.match(snow.args[5]!,/Start-Process .*YUE_SNOW_NODE .*index.mjs.*YUE_SNOW_DIR -WindowStyle Hidden/)
        assert.ok(!snow.args.join(' ').includes(options.snowlumaHomeDir))
        assert.deepEqual(snow.opts,{...opts,detached:false,windowsHide:true,env:{...process.env,YUE_SNOW_NODE:node,YUE_SNOW_DIR:options.snowlumaHomeDir}})
        assert.deepEqual(m.released,[options.qqntPath])
    }else assert.equal(snow.file,node)
    assert.deepEqual(m.ports,[5099,3456])
})
test('QQ and either listener prevent spawning',async()=>{
    for(const port of [5099,3456]){
        const m=mock(true,port)
        assert.deepEqual(await m.launch(options),{qqnt:'running',snowluma:'running'})
        assert.deepEqual(m.calls,[])
    }
})
test('invalid paths and missing files never launch the affected program',async()=>{
    for(const qqntPath of ['','QQ.exe','C:\\a.cmd','\\\\host\\share\\a.exe','D:\\a\nb.exe','E:\\a.exe:bad.exe']){
        if(qqntPath) assert.throws(()=>patchQq(qqDefaults,{qqntPath}),/INVALID_QQNT_PATH/)
        const m=mock()
        assert.deepEqual(await m.launch({...options,qqntPath,snowlumaHomeDir:''}),{qqnt:'missing',snowluma:'missing'})
        assert.deepEqual(m.calls,[])
    }
    for(const file of ['node.exe','index.mjs','QQ.exe']){
        const m=mock(false,0,file)
        const result=await m.launch(options)
        assert.equal(result[file==='QQ.exe'?'qqnt':'snowluma'],'missing')
        assert.equal(m.calls.length,1)
    }
    assert.throws(()=>patchQq(qqDefaults,{autoLaunchCompanion:1 as any}),/INVALID_QQ_CONFIG/)
})
test('asynchronous spawn errors are handled',async()=>{
    const m=mock(false,0,'',true)
    assert.deepEqual(await m.launch(options),{qqnt:'failed',snowluma:'failed'})
    assert.deepEqual(m.released,[])
})
test('old profile, persistence, smoke suppression and manual/automatic Shadow',async t=>{
    let s:DesktopService
    t.after(()=>s?.close())
    const dataDir=temp(t),dbPath=join(dataDir,'test.db')
    writeFileSync(join(dataDir,'config.json'),JSON.stringify({qq:{enabled:false}}))
    const launches:unknown[]=[]
    const cfg={dataDir,dbPath,launcher:createLauncherMock()}
    function createLauncherMock():ReturnType<typeof createLauncher>{
        return async c=>{launches.push(c);return {qqnt:'started',snowluma:'started'}}
    }
    s=new DesktopService(cfg)
    const old=s.getSettings().qq
    assert.equal(old.qqntPath,'')
    assert.equal(old.autoLaunchCompanion,false)
    await s.updateQqConfig({qqntPath:options.qqntPath,snowlumaHomeDir:options.snowlumaHomeDir,autoLaunchCompanion:true})
    await s.close()
    s=new DesktopService({...cfg,smoke:true})
    await tick()
    assert.deepEqual(launches,[])
    assert.equal(s.getSettings().qq.qqntPath,options.qqntPath)
    assert.equal(s.getSettings().qq.autoLaunchCompanion,true)
    await s.close()
    s=new DesktopService(cfg)
    await tick()
    assert.deepEqual(launches,[{...options,httpPort:3000}])
    assert.equal(s.getQqStatus().mode,'shadow')
    assert.equal(s.getQqStatus().canSend,false)
    await s.launchCompanion()
    assert.equal(launches.length,2)
    assert.equal(s.getQqStatus().mode,'shadow')
    assert.equal(s.getQqStatus().canSend,false)
})
