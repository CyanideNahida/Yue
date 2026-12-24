import {readdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import type {Row} from '../../domain/types.js'
import {Rejected,validReceipt} from '../../delivery/outbox.js'

type Connection={httpUrl:string;wsUrl:string;httpToken:string;wsToken:string}
export class OneBot {
    constructor(private c:Connection){}
    private async call(action:string,params:Row={},signal?:AbortSignal):Promise<Row>{
        const res=await fetch(this.c.httpUrl+'/'+action,{method:'POST',redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(15000),...(signal?[signal]:[])]),
            headers:{Authorization:'Bearer '+this.c.httpToken,'Content-Type':'application/json'},body:JSON.stringify(params)})
        if(res.status===426) throw new Rejected('HTTP 426，可能填错了 WebSocket 端口')
        if(!res.ok) throw Error('HTTP_ERROR')
        if(!res.body) throw Error('EMPTY_ONEBOT')
        const chunks:Buffer[]=[]
        let n=0
        for await(const chunk of res.body){
            n+=chunk.byteLength
            if(n>12*1024*1024) throw Error('ONEBOT_RESPONSE_TOO_LARGE')
            chunks.push(Buffer.from(chunk))
        }
        const r=JSON.parse(Buffer.concat(chunks,n).toString('utf8')) as Row
        if(r.status==='failed') throw new Rejected('ONEBOT_FAILED')
        if(r.status!=='ok'||r.retcode!==0) throw Error('UNCERTAIN')
        if(/^send_(private|group)_msg$/.test(action)&&!validReceipt(r.data?.message_id)) throw Error('UNCERTAIN')
        return r.data??{}
    }
    getLoginInfo(){return this.call('get_login_info')}
    getStatus(){return this.call('get_status')}
    sendPrivateMsg(user_id:string,message:unknown,signal?:AbortSignal){return this.call('send_private_msg',{user_id,message},signal)}
    sendGroupMsg(group_id:string,message:unknown,signal?:AbortSignal){return this.call('send_group_msg',{group_id,message},signal)}
    sendPoke(user_id:string,signal?:AbortSignal){return this.call('send_poke',{user_id},signal)}
    groupPoke(group_id:string,user_id:string,signal?:AbortSignal){return this.call('group_poke',{group_id,user_id},signal)}
    getForwardMsg(id:string,signal?:AbortSignal){return this.call('get_forward_msg',{id},signal)}
    getMsg(message_id:string,signal?:AbortSignal){return this.call('get_msg',{message_id},signal)}
    getImage(file:string,signal?:AbortSignal){return this.call('get_image',{file},signal)}
    getFace(face_id:number,signal?:AbortSignal){return this.call('fetch_face_entity',{face_id,refresh:false},signal)}
}
export class OneBotSocket {
    private socket:WebSocket|undefined
    private retry?:NodeJS.Timeout
    private watchdog?:NodeJS.Timeout
    private backoff=500
    private eventError=''
    private heartbeat=0
    private last=0
    private online=false
    private healthy=false
    constructor(private c:Connection,private receive:(p:Row)=>void,private factory=(url:string)=>new globalThis.WebSocket(url),
        private silence=90000,private lost=()=>{},private opened=()=>{}){}
    status(){
        const lastPacketAgoMs=this.last?Date.now()-this.last:null
        const connected=this.socket?.readyState===1&&(lastPacketAgoMs===null||lastPacketAgoMs<this.silence)
        const heartbeatAgeMs=this.heartbeat?Date.now()-this.heartbeat:null
        const fresh=connected&&heartbeatAgeMs!==null&&heartbeatAgeMs<this.silence
        return {eventError:this.eventError,connected,accountOnline:fresh&&this.online,good:fresh&&this.healthy,lastPacketAgoMs,heartbeatAgeMs}
    }
    start(){
        this.stop()
        const retry=()=>{
            clearTimeout(this.watchdog)
            this.socket=undefined
            this.retry=setTimeout(()=>this.start(),this.backoff)
            this.backoff=Math.min(30000,this.backoff*2)
            this.lost()
        }
        try{
            const s=this.socket=this.factory(this.c.wsUrl+'?access_token='+encodeURIComponent(this.c.wsToken))
            const arm=()=>{
                clearTimeout(this.watchdog)
                this.watchdog=setTimeout(()=>{if(s===this.socket){retry();s.close()}},this.silence)
            }
            arm()
            s.onopen=()=>{if(s===this.socket) this.opened()}
            s.onclose=()=>{if(s===this.socket) retry()}
            s.onerror=()=>{if(s===this.socket){retry();s.close()}}
            s.onmessage=e=>{
                if(s!==this.socket) return
                if(typeof e.data!=='string'||e.data.length>12*1024*1024) return
                let p
                try{p=JSON.parse(e.data)}
                catch{this.eventError='WS_INVALID_JSON';return}
                try{
                    this.last=Date.now()
                    this.backoff=500
                    if(p.meta_event_type==='heartbeat'){
                        this.heartbeat=this.last
                        arm()
                        this.online=p.status?.online===true
                        this.healthy=p.status?.good===true
                    }
                    const result:unknown=this.receive(p)
                    if(result instanceof Promise) void result.catch(()=>{this.eventError='WS_HANDLER_FAILED'})
                }catch{this.eventError='WS_HANDLER_FAILED'}
            }
        }catch{retry()}
    }
    stop(){
        clearTimeout(this.retry)
        clearTimeout(this.watchdog)
        const old=this.socket
        this.socket=undefined
        old?.close()
        this.heartbeat=this.last=0
        this.online=this.healthy=false
    }
}
export function discoverSnowLumaConfig(homeDir:string){
    if(!homeDir.trim()) throw Error('DIRECTORY_REQUIRED')
    const dir=join(homeDir,'config')
    const list=(v:any):Row[]=>Array.isArray(v)?v:[v]
    const enabled=(x:Row)=>x&&typeof x==='object'&&[x.enable,x.enabled].every(v=>v===undefined||v===true||v===1||v==='true')
    const configs=readdirSync(dir).sort().flatMap(file=>{
        const botUin=/^onebot_(\d+)\.json$/.exec(file)?.[1]
        if(!botUin) return []
        let raw
        try{raw=JSON.parse(readFileSync(join(dir,file),'utf8').replace(/^\uFEFF/,''))}
        catch{throw Error('INVALID_ONEBOT_JSON')}
        const nets=list(raw).filter(enabled).flatMap(x=>list(x.networks??x.network??x)).filter(enabled)
        function endpoint(names:string[],label:string){
            const s=nets.flatMap(n=>names.flatMap(k=>list(n[k]))).find(enabled)
            if(!s||!['number','string'].includes(typeof s.port)||!/^\d{1,5}$/.test(String(s.port))||+s.port<1||+s.port>65535) throw Error('INVALID_'+label+'_PORT')
            const token=Object.entries(s).find(([k,v])=>/^(?:access[_-]?)?token$/i.test(k)&&typeof v==='string'&&v.trim())?.[1]
            if(!token) throw Error('MISSING_'+label+'_TOKEN')
            return {port:+s.port,token:String(token)}
        }
        const h=endpoint(['httpServers','http','httpServer'],'HTTP')
        const w=endpoint(['wsServers','websocketServers','webSocketServers','ws','websocket','wsServer'],'WS')
        if(h.port===w.port) throw Error('DUPLICATE_PORT')
        return [{botUin,httpUrl:'http://127.0.0.1:'+h.port,wsUrl:'ws://127.0.0.1:'+w.port,httpToken:h.token,wsToken:w.token}]
    })
    if(!configs.length) throw Error('NO_ONEBOT_CONFIG')
    return configs
}
