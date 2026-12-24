import type {VerifiedImage} from '../media/image.js'
import type {Message} from './providers.js'
import {ReadFailure} from '../net/safe-fetch.js'

// These objects exist only in the active request. Persistent messages and
// usage records never need a data URI, a CDN address or a local filename.
export class Frame {
    readonly url:string
    readonly tokens:number
    constructor(img:VerifiedImage,readonly label:string){
        this.url='data:'+img.mime+';base64,'+img.data.toString('base64')
        this.tokens=256+Math.ceil(img.width/512)*Math.ceil(img.height/512)*180
    }
}
export class ReadResult {
    constructor(readonly value:unknown,readonly frames:Frame[]=[],readonly saved:unknown={read:true}){}
}
export function wireMessages(messages:Message[]){
    return messages.map(({images,...m})=>{
        if(!images?.length) return m
        if(m.role!=='user'||images.length>5) throw new ReadFailure('图片只能随用户消息发送')
        const content:unknown[]=[{type:'text',text:m.content}]
        for(const frame of images){
            if(!(frame instanceof Frame)||!/^data:image\/(?:png|jpeg|gif|webp);base64,/.test(frame.url)) throw new ReadFailure('不支持外部图片地址')
            content.push({type:'text',text:frame.label},{type:'image_url',image_url:{url:frame.url}})
        }
        return {...m,content}
    })
}
