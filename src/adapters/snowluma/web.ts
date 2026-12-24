import {readLink,webSearch} from '../../net/pages.js'
import {publicUrl,ReadFailure,reasonFor,safeFetch,type Reader} from '../../net/safe-fetch.js'
import {ReadResult} from '../../gateway/vision.js'
import type {Row} from '../../domain/types.js'
import type {Incoming} from './reserved2.js'

function observed(m:Incoming,url:string){
    for(const [raw] of m.text.matchAll(/https?:\/\/[^\s<>"'，。！？、；“”‘’【】（）\[\]]+/gi)){
        try{
            if(publicUrl(raw).href===url||publicUrl(raw.replace(/[).,!;]+$/,'')).href===url) return true
        }catch{/* invalid URL in the message */}
    }
    return false
}
export class WebTurn {
    private remaining=4
    constructor(private seen:Incoming[],private enabled:()=>boolean,private signal:AbortSignal,
        private secrets:string[],private read:Reader=safeFetch){}
    async execute(name:string,a:Row){
        if(this.remaining--<=0) throw new ReadFailure('本轮联网次数达到上限')
        const value=name==='link_read'?a.url:a.query
        if(typeof value!=='string'||!value.trim()||this.secrets.some(k=>k&&value.includes(k))) throw new ReadFailure('无效的链接或搜索词')
        try{
            if(name==='link_read'){
                const url=publicUrl(value).href
                if(!this.seen.some(m=>observed(m,url))) throw new ReadFailure('只可读取当前会话中对方发来的链接')
                return new ReadResult(await readLink(url,this.signal,this.read))
            }
            if(name!=='web_search'||!this.enabled()) throw new ReadFailure('联网搜索已关闭')
            return new ReadResult(await webSearch(value,this.signal,this.read))
        }catch(e){
            this.signal.throwIfAborted()
            throw new ReadFailure(e instanceof Error&&e.name==='TimeoutError'?'读取超时，暂时无法核实':reasonFor(e))
        }
    }
}
