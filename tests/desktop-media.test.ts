import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {inflateSync} from 'node:zlib'
import {temp} from './helpers.js'
import {DesktopService} from '../src/desktop/service.js'
import {readConfig,patchConfig} from '../src/desktop/config.js'
import {verifyImage,localLimit} from '../src/media/image.js'
import {openDatabase} from '../src/db/open.js'
import {migrate} from '../src/db/migrate.js'
import {mediaResponse} from '../src/desktop/media.js'
import {transcript,record} from '../src/adapters/snowluma/live.js'
import {SourceCache} from '../src/adapters/snowluma/media.js'

test('build produces seven RGBA PNG-in-ICO sizes from the transparent source',()=>{
    const ico=readFileSync('assets/icon.ico')
    assert.equal(ico.toString('hex',0,6),'000001000700')
    for(const [i,n] of [16,24,32,48,64,128,256].entries()){
        const p=6+i*16,start=ico.readUInt32LE(p+12)
        const png=ico.subarray(start,start+ico.readUInt32LE(p+8))
        assert.deepEqual([ico[p]||256,ico[p+1]||256],[n,n])
        const img=verifyImage(png)
        assert.deepEqual([img.width,img.height,png[25]],[n,n,6])
        const pixels=inflateSync(png.subarray(41,41+png.readUInt32BE(33)))
        assert.equal(pixels.length,n*(4*n+1))
        if(n===256){
            const icon=verifyImage(readFileSync('assets/icon.png'))
            assert.deepEqual([icon.width,icon.height],[512,512])
            assert.ok(pixels.some((v,i)=>i%1025===4&&v===0))
        }
    }
})
test('QQ live preferences persist and budget follows owner QQ history',async t=>{
    let s:DesktopService,db:ReturnType<typeof openDatabase>
    t.after(async()=>{db?.close();await s?.close()})
    const dataDir=temp(t),dbPath=join(dataDir,'live.db')
    s=new DesktopService({dataDir,dbPath,smoke:true})
    const c=s.getSettings()
    assert.deepEqual([c.traceLevel,c.showActivity],['standard',true])
    for(const traceLevel of ['minimal','standard','detailed'] as const){
        const showActivity=traceLevel==='standard'
        await s.updateSettings({traceLevel,showActivity})
        const saved=readConfig(dataDir)
        assert.deepEqual([saved.traceLevel,saved.showActivity],[traceLevel,showActivity])
    }
    await assert.rejects(s.updateSettings({traceLevel:'other' as never}))
    await assert.rejects(s.updateSettings({showActivity:1 as never}))
    const empty=s.getQqLive().context
    assert.deepEqual([empty.tokens,empty.window,empty.fillPercent,empty.cacheHitRate],[0,1000000,0,null])
    db=openDatabase(dbPath)
    const id='qq:private:'+c.qq.ownerQQ
    db.prepare("insert into threads values(?,'owner','qq',?,0)").run(id,id)
    const before=s.getQqLive().context
    const insert=db.prepare("insert into messages(id,scope,thread_id,channel,role,source_key,body,occurred_at,received_at,turn_id) values(?,'owner',?,'qq',?,?,?,1,1,'turn')")
    for(const role of ['user','assistant']) insert.run(role,id,role,role,'聊天'.repeat(200))
    const after=s.getQqLive().context
    assert.ok(after.tokens>before.tokens&&after.uncompressedTurns>before.uncompressedTurns)
    assert.equal(after.soft,c.softCompactTokens)
    assert.equal(after.fillPercent,100*after.tokens/after.soft)
    assert.equal(after.windowPercent,100*after.tokens/after.window)
})

test('custom media persists independently, validates images and slots, and clears',async t=>{
    let s:DesktopService
    t.after(()=>s?.close())
    const dataDir=temp(t)
    s=new DesktopService({dataDir,smoke:true})
    const src=join(dataDir,'头像.png'),png=readFileSync('assets/icon.png')
    writeFileSync(src,'fake')
    await assert.rejects(s.pickCustomMedia('avatar-yue',src))
    writeFileSync(src,Buffer.alloc(localLimit+1))
    await assert.rejects(s.pickCustomMedia('chat-bg',src))
    assert.throws(()=>patchConfig(readConfig(dataDir),{chatBg:'../avatar.png'}))
    const c=s.getSettings()
    assert.deepEqual([c.chatBgOpacity,c.chatBgBlur],[0.35,2])
    assert.deepEqual([c.chatBgFit,c.chatBgPosition],['ambient',50])
    for(const chatBgFit of ['cover','contain','ambient'] as const){
        for(const chatBgPosition of [0,50,100]){
            await s.updateSettings({chatBgFit,chatBgPosition})
            const saved=readConfig(dataDir)
            assert.deepEqual([saved.chatBgFit,saved.chatBgPosition],[chatBgFit,chatBgPosition])
        }
    }
    for(const chatBgPosition of [-1,101,1.5,NaN,Infinity]) await assert.rejects(s.updateSettings({chatBgPosition}))
    await assert.rejects(s.updateSettings({chatBgFit:'stretch' as never}))
    await assert.rejects(s.updateSettings({chatBgBlur:13}))
    await assert.rejects(s.updateSettings({chatBgOpacity:0.1}))
    await s.updateSettings({chatBgBlur:0,chatBgOpacity:0.9})
    for(const [slot,key] of [['avatar-yue','yueAvatar'],['avatar-user','userAvatar'],['chat-bg','chatBg']] as const){
        writeFileSync(src,png)
        const url=await s.pickCustomMedia(slot,src)
        unlinkSync(src)
        const saved=readConfig(dataDir)
        assert.ok(saved[key]?.startsWith(slot+'-')&&saved[key]?.endsWith('.png'))
        assert.deepEqual([saved.chatBgBlur,saved.chatBgOpacity],[0,0.9])
        assert.deepEqual(Buffer.from(await s.mediaResponse(url).arrayBuffer()),png)
        assert.equal(s.mediaResponse(url,'POST').status,403)
        for(const path of ['custom/../avatar-yue','custom/%2e%2e/avatar-yue','custom/'+slot+'?v=1&path=x','custom/'+slot+'.png','custom/__proto__','stickers/..%2fconfig.json','bad@custom/'+slot])
            assert.equal(s.mediaResponse('yue-media://'+path).status,404)
        await s.clearCustomMedia(slot)
        assert.equal(readConfig(dataDir)[key],'')
        assert.ok(!existsSync(join(dataDir,'media','custom',saved[key]!)))
        assert.equal(s.mediaResponse(url).status,404)
    }
})
test('large animated GIF is a short transcript URL, resolved only from verified available media',async t=>{
    const dir=temp(t),db=openDatabase(':memory:'),root=join(dir,'media','stickers')
    t.after(()=>db.close())
    migrate(db)
    mkdirSync(root,{recursive:true})
    const tiny=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64')
    const gif=Buffer.concat([tiny.subarray(0,19),Buffer.from([33,254]),Buffer.alloc(256*33000,255),Buffer.from([0]),tiny.subarray(19,-1),tiny.subarray(19)])
    const img=verifyImage(gif,'image/gif',localLimit)
    assert.ok(img.animated&&gif.length>512*1024)
    const file=img.sha+'.gif',id='s0123456789abcdef'
    writeFileSync(join(root,file),gif)
    db.exec(`insert into scopes values('owner','yue','owner','owner',0);
        insert into threads values('t','owner','qq','t',0);
        insert into stickers(id,scope,source,availability,relative_path) values('a','owner','local','unverified','a.gif');
        insert into deliveries(delivery_id,scope,thread_id,turn_id,channel,action,part_no,payload_json,payload_hash,state,created_at,updated_at,confirmed_at)
        values('d','owner','t','a','qq','sticker',0,'{"stickerId":"a"}','h','confirmed',0,1,1)`)
    db.prepare("insert into sticker_media values('a',?,'available',?,?,?,?)").run(id,file,img.sha,gif.length,img.mime)
    const url=transcript(db,'t',root)[0]!.image!
    assert.equal(url,'yue-media://stickers/'+id)
    const read=()=>mediaResponse(db,dir,readConfig(dir),url)
    const res=read()
    assert.equal(res.headers.get('Content-Type'),'image/gif')
    assert.deepEqual(Buffer.from(await res.arrayBuffer()),gif)
    writeFileSync(join(root,file),tiny)
    assert.equal(read().status,404)
    db.exec("update sticker_media set state='missing'")
    assert.equal(transcript(db,'t',root)[0]!.image,undefined)
    const cache=new SourceCache(),attachment={kind:'image' as const,index:1}
    const m={at:false,poke:false,speaker:'123',sourceKey:'1',msgId:'1',text:'[图片]',receivedAt:2,attachments:[attachment]}
    record(db,'t',m)
    cache.remember(m,[{...attachment,inline:tiny.toString('base64')}])
    const sha=transcript(db,'t',root,cache).at(-1)!.cached![0]!
    assert.deepEqual(cache.cachedImage(sha)?.data,tiny)
})

test('custom wallpapers stream large PNG and padded JPEG without QQ transport limits',async t=>{
    let s:DesktopService
    t.after(()=>s?.close())
    const dataDir=temp(t)
    s=new DesktopService({dataDir,smoke:true})
    const src=join(dataDir,'wallpaper.jpg')
    for(const [mime,data] of [
        ['image/png',Buffer.concat([readFileSync('assets/icon.png'),Buffer.alloc(13*1024*1024)])],
        ['image/jpeg',Buffer.concat([Buffer.from('/9j/4AAQSkZJRgABAQEAeAB4AAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5/ooooA//2Q==','base64'),Buffer.alloc(24)])]
    ] as const){
        writeFileSync(src,data)
        const res=s.mediaResponse(await s.pickCustomMedia('chat-bg',src))
        assert.equal(res.status,200)
        assert.equal(res.headers.get('content-length'),String(data.length))
        assert.equal(res.headers.get('content-type'),mime)
        const reader=res.body!.getReader()
        let bytes=0,chunks=0
        for(;;){
            const {done,value}=await reader.read()
            if(done) break
            bytes+=value.length
            chunks++
        }
        assert.equal(bytes,data.length)
        if(mime==='image/png') assert.ok(chunks>1)
    }
})
