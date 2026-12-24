import {closeSync,createReadStream,fstatSync,openSync,readSync} from 'node:fs'
import {copyFile,mkdir,rename,rm} from 'node:fs/promises'
import {Readable} from 'node:stream'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {one,type YueDatabase} from '../domain/types.js'
import {checked} from '../import/media.js'
import {localImage} from '../media/stickers.js'
import {inspectCustom} from '../media/image.js'
import {validMediaName,mediaKey,patchConfig,saveConfig,type SecretCodec,type Config,type Slot} from './config.js'

function inspect(file:string){
    const fd=openSync(file,'r')
    try{
        const stat=fstatSync(fd)
        if(!stat.isFile()||stat.size>50*1024*1024) throw Error('INVALID_IMAGE')
        const buf=Buffer.alloc(32)
        const b=buf.subarray(0,readSync(fd,buf,0,32,0))
        const head=b.toString('latin1')
        const ext=b.toString('hex',0,8)==='89504e470d0a1a0a'?'png':
            b.toString('hex',0,3)==='ffd8ff'?'jpg':
            /^GIF8[79]a/.test(head)?'gif':
            head.startsWith('RIFF')&&head.startsWith('WEBP',8)?'webp':
            head.startsWith('BM')&&b.length>=14?'bmp':
            head.startsWith('ftyp',4)&&[8,16,20,24,28].some(i=>/^avi[fs]$/.test(head.slice(i,i+4)))?'avif':''
        if(!ext) throw Error('INVALID_IMAGE')
        const data=Buffer.allocUnsafe(stat.size)
        for(let n=0;n<data.length;){
            const count=readSync(fd,data,n,data.length-n,n)
            if(!count) throw Error('INVALID_IMAGE')
            n+=count
        }
        try{inspectCustom(data,ext)}catch{throw Error('INVALID_IMAGE')}
        return {ext,size:stat.size,mime:'image/'+(ext==='jpg'?'jpeg':ext)}
    }finally{closeSync(fd)}
}
export async function changeMedia(dir:string,config:Config,slot:Slot,source?:string,codec?:SecretCodec,requireEncryption=false){
    const key=mediaKey(slot),root=join(dir,'media','custom')
    const old=config[key]
    const img=source?inspect(source):null
    const name=img?slot+'-'+Date.now()+'-'+randomUUID()+'.'+img.ext:''
    const next=patchConfig(config,{[key]:name})
    const previous=old?checked(root,old):null
    if(source&&img){
        const target=checked(root,name)
        await mkdir(root,{recursive:true})
        const tmp=checked(root,randomUUID()+'.tmp')
        try{
            await copyFile(source,tmp)
            if(inspect(tmp).ext!==img.ext) throw Error('INVALID_IMAGE')
            await rename(tmp,target)
        }finally{await rm(tmp,{force:true})}
    }
    try{saveConfig(dir,next,codec,requireEncryption)}
    catch(error){
        if(name) await rm(checked(root,name),{force:true}).catch(()=>{})
        throw error
    }
    if(previous&&old!==name) await rm(previous,{force:true}).catch(()=>{})
    return next
}
export function mediaResponse(db:YueDatabase,dir:string,config:Config,url:string,method='GET'){
    if(method!=='GET') return new Response(null,{status:403})
    try{
        const sticker=/^yue-media:\/\/stickers\/(s[0-9a-f]{16})$/.exec(url)
        const custom=/^yue-media:\/\/custom\/(avatar-yue|avatar-user|chat-bg)(?:\?v=\d{1,16})?$/.exec(url)
        let img
        if(sticker){
            const row=one(db,`select m.* from sticker_media m join stickers s on s.id=m.original
                where s.scope='owner' and m.state='available' and m.short_id=?`,sticker[1]!)
            img=localImage(join(dir,'media','stickers'),row)
        }else if(custom){
            const slot=custom[1] as Slot,name=config[mediaKey(slot)]
            if(!name||!validMediaName(slot,name)) throw Error()
            const file=checked(join(dir,'media','custom'),name)
            const {mime,size}=inspect(file)
            return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>,{
                headers:{'Content-Type':mime,'Content-Length':String(size),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
        }else throw Error()
        return new Response(new Uint8Array(img.data),{headers:{'Content-Type':img.mime,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
    }catch{return new Response(null,{status:404})}
}
