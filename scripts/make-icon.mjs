import {readFileSync,writeFileSync} from 'node:fs'
import {crc32,inflateSync,deflateSync} from 'node:zlib'

const src=readFileSync('assets/icon-source.png')
const width=src.readUInt32BE(16), stride=width*4
if(src.toString('hex',0,8)!=='89504e470d0a1a0a'||width!==src.readUInt32BE(20)||src.toString('hex',24,29)!=='0806000000')
    throw Error('Expected square non-interlaced RGBA8 PNG')
const parts=[]
for(let i=8;i<src.length;){
    const end=i+8+src.readUInt32BE(i)
    if(crc32(src.subarray(i+4,end))!==src.readUInt32BE(end)) throw Error('PNG CRC')
    if(src.toString('ascii',i+4,i+8)==='IDAT') parts.push(src.subarray(i+8,end))
    i=end+4
}
const raw=inflateSync(Buffer.concat(parts))
if(raw.length!==width*(stride+1)) throw Error('PNG length')
const pixels=Buffer.alloc(width*stride)
function paeth(a,b,c){
    const x=Math.abs(b-c),y=Math.abs(a-c),z=Math.abs(a+b-2*c)
    return x<=y&&x<=z?a:y<=z?b:c
}
for(let y=0,i=0,p=0;y<width;y++){
    const filter=raw[i++]
    if(filter>4) throw Error('PNG filter')
    for(let x=0;x<stride;x++,p++){
        const a=x>=4?pixels[p-4]:0,b=y?pixels[p-stride]:0,c=x>=4&&y?pixels[p-stride-4]:0
        pixels[p]=raw[i++]+(filter===0?0:filter===1?a:filter===2?b:filter===3?(a+b)>>1:paeth(a,b,c))
    }
}
function chunk(name,data=Buffer.alloc(0)){
    const out=Buffer.alloc(data.length+12)
    out.writeUInt32BE(data.length)
    out.write(name,4)
    data.copy(out,8)
    out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length-4)
    return out
}
function resize(n){
    // Exact box coverage, with premultiplied alpha to avoid transparent-edge halos.
    const out=Buffer.alloc(n*(4*n+1)),scale=width/n
    for(let y=0;y<n;y++) for(let x=0;x<n;x++){
        const left=x*scale,top=y*scale,right=(x+1)*scale,bottom=(y+1)*scale
        let r=0,g=0,b=0,a=0
        for(let j=Math.floor(top);j<bottom;j++) for(let i=Math.floor(left);i<right;i++){
            const p=4*(j*width+i)
            const w=(Math.min(i+1,right)-Math.max(i,left))*(Math.min(j+1,bottom)-Math.max(j,top))*pixels[p+3]
            a+=w
            r+=pixels[p]*w
            g+=pixels[p+1]*w
            b+=pixels[p+2]*w
        }
        if(a) out.set([Math.round(r/a),Math.round(g/a),Math.round(b/a),Math.round(a/(scale*scale))],y*(4*n+1)+1+4*x)
    }
    const header=Buffer.from(src.subarray(16,29))
    header.writeUInt32BE(n)
    header.writeUInt32BE(n,4)
    return Buffer.concat([src.subarray(0,8),chunk('IHDR',header),chunk('IDAT',deflateSync(out,{level:9})),chunk('IEND')])
}
const sizes=[16,24,32,48,64,128,256],images=sizes.map(resize)
const index=Buffer.alloc(6+16*sizes.length)
index.writeUInt16LE(1,2)
index.writeUInt16LE(sizes.length,4)
let offset=index.length
images.forEach((img,i)=>{
    const p=6+16*i
    index[p]=index[p+1]=sizes[i]%256
    index.writeUInt16LE(1,p+4)
    index.writeUInt16LE(32,p+6)
    index.writeUInt32LE(img.length,p+8)
    index.writeUInt32LE(offset,p+12)
    offset+=img.length
})
writeFileSync('assets/icon.png',resize(512))
writeFileSync('assets/icon.ico',Buffer.concat([index,...images]))
