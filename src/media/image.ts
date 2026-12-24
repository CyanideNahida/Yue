import {crc32} from 'node:zlib'
import {hash} from '../domain/identity.js'
import {ReadFailure} from '../net/safe-fetch.js'

export const imageLimit=8*1024*1024
export type VerifiedImage={data:Buffer;ext:'png'|'gif'|'jpg'|'webp';mime:string;sha:string;width:number;height:number;animated:boolean}
const bad=()=>new ReadFailure('不是有效的 PNG、JPEG、GIF 或 WebP 图片')

function dimensions(w:number,h:number,frames=1){
    if(!w||!h||Math.max(w,h)>16384||w*h>40_000_000||frames>600||w*h*frames>300_000_000)
        throw new ReadFailure('图片尺寸或帧数超过上限')
    return {width:w,height:h,animated:frames>1}
}
export function customDimensions(w:number,h:number,frames=1){
    if(!(w>0&&h>0)||Math.max(w,h)>20000||w*h>150_000_000||!frames||frames>2000||w*h*frames>600_000_000) throw bad()
    return {width:w,height:h,animated:frames>1}
}
const standard=dimensions
function png(b:Buffer,dimensions=standard){
    if(b.toString('hex',0,16)!=='89504e470d0a1a0a0000000d49484452') throw bad()
    let payload=0,frames=1
    for(let i=8,chunks=0;i+12<=b.length;){
        const size=b.readUInt32BE(i),end=i+8+size,name=b.toString('latin1',i+4,i+8)
        if(++chunks>16384||end+4>b.length||b.readUInt32BE(end)!==crc32(b.subarray(i+4,end))) throw bad()
        if(name==='IDAT') payload+=size
        if(name==='acTL'&&size===8) frames=b.readUInt32BE(i+8)
        if(name==='IEND'&&payload&&size===0&&(dimensions===customDimensions||end+4===b.length)) return dimensions(b.readUInt32BE(16),b.readUInt32BE(20),frames)
        i=end+4
    }
    throw bad()
}
function gif(b:Buffer,dimensions=standard){
    let i=13,frames=0
    const table=(flags:number)=>flags&128?3*(2<<(flags&7)):0
    i+=table(b[10]!)
    while(i<b.length){
        const tag=b[i++]
        if(tag===59&&i===b.length&&frames) return dimensions(b.readUInt16LE(6),b.readUInt16LE(8),frames)
        if(tag===33) i++
        else if(tag===44&&i+10<b.length){
            dimensions(b.readUInt16LE(i+4),b.readUInt16LE(i+6))
            i+=10+table(b[i+8]!)
            if(!b[i]) throw bad()
            frames++
        }else throw bad()
        while(i<b.length&&b[i]) i+=1+b[i]!
        i++
    }
    throw bad()
}
function jpeg(b:Buffer,dimensions=standard){
    if(dimensions===customDimensions){
        const end=b.lastIndexOf(Buffer.from([255,217]))
        if(end<2) throw bad()
        b=b.subarray(0,end+2)
    }
    if(b.toString('hex',0,3)!=='ffd8ff'||b.toString('hex',b.length-2)!=='ffd9') throw bad()
    let shape
    for(let i=2;i+4<b.length;){
        if(b[i++]!==255) throw bad()
        while(b[i]===255) i++
        if(i+3>b.length) throw bad()
        const code=b[i++]!,len=b.readUInt16BE(i)
        if(len<2||i+len>b.length-2) throw bad()
        if(code>=192&&code<=207&&![196,200,204].includes(code)&&len>=8) shape=dimensions(b.readUInt16BE(i+5),b.readUInt16BE(i+3))
        if(code===218&&shape&&i+len<b.length-2) return shape
        i+=len
    }
    throw bad()
}
function webp(b:Buffer,dimensions=standard){
    if(b.length<25||b.readUInt32LE(4)!==b.length-8||b.toString('latin1',8,12)!=='WEBP') throw bad()
    let shape,frames=0,valid=false
    for(let i=12;i<b.length;){
        if(i+8>b.length) throw bad()
        const name=b.toString('latin1',i,i+4),len=b.readUInt32LE(i+4),p=i+8
        i=p+len+(len&1)
        if(i>b.length) throw bad()
        if(name==='VP8X'&&len===10) shape=dimensions(b.readUIntLE(p+4,3)+1,b.readUIntLE(p+7,3)+1)
        if(name==='VP8L'&&len>5&&b[p]===47){
            const word=b.readUInt32LE(p+1)
            shape=dimensions((word&16383)+1,((word>>>14)&16383)+1)
            valid=true
        }
        if(name==='VP8 '&&len>10&&b.toString('hex',p+3,p+6)==='9d012a'){
            shape=dimensions(b.readUInt16LE(p+6)&16383,b.readUInt16LE(p+8)&16383)
            valid=true
        }
        if(name==='ANMF'&&len>24){frames++;valid=true}
    }
    if(!shape||!valid) throw bad()
    return dimensions(shape.width,shape.height,frames||1)
}
export function inspectCustom(b:Buffer,ext:string){
    if(ext==='bmp'){
        const offset=b.readUInt32LE(10),header=b.readUInt32LE(14)
        if(offset<header+14||offset>=b.length||b.readUInt32LE(2)>b.length) throw bad()
        if(header===12) return customDimensions(b.readUInt16LE(18),b.readUInt16LE(20))
        if(header<40||b.readUInt16LE(26)!==1) throw bad()
        const w=b.readInt32LE(18),h=Math.abs(b.readInt32LE(22)),bits=b.readUInt16LE(28)
        if(!bits||!b.readUInt32LE(30)&&offset+4*Math.ceil(w*bits/32)*h>b.length) throw bad()
        return customDimensions(w,h)
    }
    if(ext==='avif'){
        const i=b.indexOf('ispe')
        if(i<4||b.indexOf('mdat')<0) throw bad()
        return customDimensions(b.readUInt32BE(i+8),b.readUInt32BE(i+12))
    }
    return (ext==='png'?png:ext==='gif'?gif:ext==='jpg'?jpeg:webp)(b,customDimensions)
}
export const localLimit=10*1024*1024
export function verifyImage(data:Buffer,contentType='',limit=imageLimit):VerifiedImage{
    if(data.length>limit) throw new ReadFailure('图片超过 '+limit/1048576+' MiB 上限')
    if(data.length<14) throw bad()
    const prefix=data.toString('latin1',0,6)
    const ext=data[0]===137?'png':data[0]===255?'jpg':/^GIF8[79]a$/.test(prefix)?'gif':prefix.startsWith('RIFF')?'webp':null
    if(!ext) throw bad()
    const mime=ext==='jpg'?'image/jpeg':'image/'+ext
    const declared=contentType.split(';')[0]!.trim().toLowerCase().replace(/^image\/jpg$/,'image/jpeg')
    if(declared&&declared!=='application/octet-stream'&&declared!==mime) throw new ReadFailure('响应类型与图片文件头不一致')
    const shape=({png,gif,jpg:jpeg,webp})[ext](data)
    return {data,ext,mime,sha:hash(data),...shape}
}
