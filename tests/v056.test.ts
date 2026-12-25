import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {verifyImage,inspectCustom} from '../src/media/image.js'
import {executionCode} from '../src/ops/execution-archive.js'
import {MediaTurn,SourceCache} from '../src/adapters/snowluma/media.js'
import {parseSegments} from '../src/adapters/snowluma/segments.js'
import {ReadResult} from '../src/gateway/vision.js'
import {memory,temp} from './helpers.js'

const hex=(s:string)=>Buffer.from(s,'hex')
const photo=Buffer.from('/9j/4AAQSkZJRgABAQEAeAB4AAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5/ooooA//2Q==','base64')
const tail=Buffer.alloc(14488)
tail.write('ftypMP42 XMP UltraHDR')
photo.copy(tail,200)
const padded=Buffer.concat([photo,tail])
function check(main:Buffer,suffix:Buffer){
    const input=Buffer.concat([main,suffix]),img=verifyImage(input,'image/jpeg')
    assert.deepEqual(img.data,main)
    assert.equal(img.sha,verifyImage(main).sha)
    assert.equal(img.data.subarray(-2).toString('hex'),'ffd9')
    assert.deepEqual(inspectCustom(input,'jpg'),{width:1,height:1,animated:false})
}
test('v056 phone JPEG strips padding, video and secondary images before hashing',()=>{
    for(const suffix of [tail,Buffer.alloc(24),Buffer.from('vendor')]) check(photo,suffix)
    assert.throws(()=>verifyImage(padded,'image/jpeg',photo.length))
    assert.throws(()=>verifyImage(padded,'image/png'))
})
const app=hex('ffe10000457869660000')
app.writeUInt16BE(app.length-2+photo.length,2)
const embedded=Buffer.concat([hex('ffd8'),app,photo,photo.subarray(2,-2),hex('ff00abffd0cdffffd9')])
test('v056 skips EXIF thumbnail, stuffed bytes, restart and fill bytes',()=>{
    check(embedded,tail)
    assert.throws(()=>verifyImage(embedded.subarray(0,-2)))
})
// Single-component progressive frame with separate DC and AC scans.
const frame='ffd8ffc2000b080001000101011100'
const dc='ffda00080101000000001f'
const ac='ffda0008010100013f003f'
test('v056 progressive JPEG resumes at markers between scans',()=>{
    check(hex(frame+dc+'fffe0004ffd9'+ac+'ffd9'),tail)
    assert.throws(()=>verifyImage(hex(frame+dc+ac)))
})
test('v056 rejects broken markers, missing scans, zero dimensions and other invalid formats',()=>{
    const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64')
    const png=readFileSync('fixtures/synthetic/旧 桥/图 库/图.png')
    for(const input of [photo.subarray(0,-2),photo.subarray(1),hex(frame+'ffd9'),hex(frame+dc+'ffd8ffd9'),
        hex(frame.replace('080001','080000')+dc+'ffd9'),hex(frame+dc.replace('0008','0001')+'ffd9'),
        hex(frame+'ffe1ffff'+dc+'ffd9'),Buffer.from('<svg>fake image</svg>'),
        Buffer.concat([gif,Buffer.from('more')]),png.subarray(0,-1)]) assert.throws(()=>verifyImage(input))
})
test('v056 QQ passes only the main JPEG to vision and distinguishes failed reads from denial',async t=>{
    const db=memory(t),root=temp(t)
    const message=[{type:'image',data:{url:'https://cdn.example/photo.jpg'}}]
    const {sources,...parts}=parseSegments(message)
    const msg={...parts,msgId:'25',seq:3,speaker:'12',sourceKey:'x',poke:false}
    const bot={getMsg:async()=>({message,sender:{user_id:12}}),getFace:async()=>({}),getForwardMsg:async()=>({})}
    async function read(body:Buffer){
        const cache=new SourceCache()
        cache.remember(msg,sources)
        const turn=new MediaTurn(db,root,bot,cache,[msg],'12',new AbortController().signal,
            async url=>({url:new URL(url),type:'image/jpeg',body}))
        const result=await turn.execute('qq_get_message_images',{seq:3})
        assert.ok(result instanceof ReadResult)
        return result
    }
    const ok=await read(padded)
    assert.deepEqual(ok.value,{ok:true,count:1,notes:[]})
    assert.equal(ok.frames[0]?.url,'data:image/jpeg;base64,'+photo.toString('base64'))
    const failed=await read(photo.subarray(0,-2))
    assert.equal(failed.frames.length,0)
    assert.partialDeepStrictEqual(failed.value,{ok:false,count:0,error:'IMAGE_READ_FAILED'})
    assert.ok((failed.value as {notes:string[]}).notes.length)
    assert.equal(executionCode('IMAGE_READ_FAILED'),'IMAGE_READ_FAILED')
})
