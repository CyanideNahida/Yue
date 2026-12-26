import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,rm,writeFile,symlink,mkdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,basename} from 'node:path'
import {checkUpdate,compareVersions,installUpdate} from '../src/desktop/updater.js'

const current='0.1.1'
async function fixture(t:TestContext){
    const dir=await mkdtemp(join(tmpdir(),'玥 更新-'))
    t.after(()=>rm(dir,{force:true,recursive:true}))
    const data=Buffer.from('fake')
    const manifest={version:'0.1.2',installer:'Yue Setup 0.1.2.exe',size:data.length,notes:['更新说明'],
        releasedAt:new Date().toISOString(),sha256:createHash('sha256').update(data).digest('hex')}
    const file=join(dir,manifest.installer),path=join(dir,'update-manifest.json')
    const save=(patch:object={})=>writeFile(path,JSON.stringify({...manifest,...patch}))
    await writeFile(file,data)
    await save()
    return {dir,file,path,save,manifest}
}
test('strict semver and numeric prerelease ordering',()=>{
    for(const [a,b] of [['1.0.0','0.99.99'],['0.10.0','0.9.9'],['1.0.0','1.0.0-rc.2'],['1.0.0-rc.10','1.0.0-rc.2'],['1.0.0-a','1.0.0-9']] as const){
        assert.equal(compareVersions(a,b),1)
        assert.equal(compareVersions(b,a),-1)
    }
    assert.equal(compareVersions('1.2.3+build','1.2.3'),0)
    for(const invalid of ['01.2.3','1.0','v1.0.1','1.0.1-03','1.2.3-x_y','1.2.3+']) assert.throws(()=>compareVersions(invalid,current))
})
test('available, same, older, missing and malformed manifests',async t=>{
    const {dir,manifest,save,path}=await fixture(t)
    const result=await checkUpdate(current,dir)
    assert.ok(result.status==='available')
    assert.equal(result.size,4)
    assert.deepEqual(result.notes,manifest.notes)
    for(const v of [manifest.version,'1.0.0']) assert.equal((await checkUpdate(v,dir)).status,'up-to-date')
    for(const patch of [{size:3},{notes:[42]},{releasedAt:'invalid'},{sha256:'0'.repeat(64)},{version:'v1'}]){
        await save(patch)
        assert.equal((await checkUpdate(current,dir)).status,'error')
    }
    await writeFile(path,'{')
    assert.equal((await checkUpdate(current,dir)).status,'error')
    await rm(path)
    assert.equal((await checkUpdate(current,dir)).status,'error')
    assert.equal((await checkUpdate(current,'')).status,'unconfigured')
})
test('reject traversal, UNC, arbitrary executables and links',async t=>{
    const {dir,save,file}=await fixture(t)
    for(const installer of ['../x.exe','..\\x.exe','\\\\host\\x.exe','a/b.exe','D:\\x.exe','x.exe','x.cmd','x..exe','x.exe:stream']){
        await save({installer})
        assert.equal((await checkUpdate(current,dir)).status,'error')
    }
    await save()
    await rm(file)
    const target=join(dir,'other.exe')
    await writeFile(target,'fake')
    try{await symlink(target,file,'file')}
    catch(e){
        if((e as NodeJS.ErrnoException).code!=='EPERM') throw e
        await mkdir(join(dir,'other'))
        await symlink(join(dir,'other'),file,'junction')
    }
    assert.equal((await checkUpdate(current,dir)).status,'error')
    const alias=join(dir,'alias')
    await symlink(dir,alias,'junction')
    assert.equal((await checkUpdate(current,alias)).status,'error')
})
test('installation verifies again, protects portable and shuts down before detached launch',async t=>{
    const {dir,file,manifest,save}=await fixture(t)
    const old=process.env.PORTABLE_EXECUTABLE_FILE
    t.after(()=>{if(old===undefined) delete process.env.PORTABLE_EXECUTABLE_FILE;else process.env.PORTABLE_EXECUTABLE_FILE=old})
    const events:string[]=[]
    const hooks:Parameters<typeof installUpdate>[2]={
        expected:manifest,
        shadow:async()=>{events.push('shadow')},close:async()=>{events.push('close')},
        start:async(path,args,options)=>{
            assert.equal(basename(path),manifest.installer)
            assert.notEqual(path,file)
            assert.deepEqual(args,['/S','--updated','--force-run'])
            assert.deepEqual(options,{detached:true,shell:false,stdio:'ignore'})
            events.push('spawn')
            return {unref(){events.push('unref')}}
        },exit:()=>events.push('exit')
    }
    const run=async()=> (await installUpdate(current,dir,hooks)).status
    process.env.PORTABLE_EXECUTABLE_FILE='portable.exe'
    assert.equal(await run(),'portable')
    delete process.env.PORTABLE_EXECUTABLE_FILE
    assert.equal((await checkUpdate(current,dir)).status,'available')
    await writeFile(file,'evil')
    assert.equal(await run(),'error')
    await save({sha256:createHash('sha256').update('evil').digest('hex')})
    assert.equal(await run(),'error')
    assert.deepEqual(events,[])
    await writeFile(file,'fake')
    await save()
    assert.equal(await run(),'installing')
    assert.deepEqual(events,['shadow','close','spawn','unref'])
    await new Promise(resolve=>setTimeout(resolve,300))
    assert.deepEqual(events,['shadow','close','spawn','unref','exit'])
})
