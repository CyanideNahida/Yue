import {lookup} from 'node:dns/promises'
import {BlockList,isIP} from 'node:net'
import {get as httpGet,type IncomingMessage} from 'node:http'
import {get as httpsGet} from 'node:https'

// Only public, routable addresses. Deny transition prefixes instead of
// relying on spellings of the IPv4 address embedded in them.
const excluded=new BlockList()
for(const cidr of [
    '0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
    '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
    '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3','168.63.129.16/32',
    '2001::/23','2001:db8::/32','2002::/16','3fff::/20'
]){
    const [ip,bits]=cidr.split('/')
    excluded.addSubnet(ip!,Number(bits),ip!.includes(':')?'ipv6':'ipv4')
}
const unicast=new BlockList()
unicast.addSubnet('2000::',3,'ipv6')
export function publicAddress(ip:string){
    if(ip.includes('%')) return false
    const family=isIP(ip)
    if(family===4) return !excluded.check(ip,'ipv4')
    return family===6&&unicast.check(ip,'ipv6')&&!excluded.check(ip,'ipv6')
}

export class ReadFailure extends Error {}
export function reasonFor(e:unknown){
    return e instanceof ReadFailure?e.message:'连接失败或服务暂时不可用'
}
const rejectAddress=()=>new ReadFailure('仅可读取公网 HTTP(S) 地址，已拒绝内网、回环或保留地址')
const hostOf=(u:URL)=>u.hostname.replace(/^\[|\]$/g,'').replace(/\.$/,'')
export function publicUrl(input:string,base?:URL){
    if(!input||input.length>4096||/[\u0000-\u001f\u007f\\]/.test(input)) throw rejectAddress()
    const u=URL.parse(input,base)
    if(!u||!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port) throw rejectAddress()
    const host=hostOf(u)
    if(isIP(host)){
        if(!publicAddress(host)) throw rejectAddress()
    }else if(!host.includes('.')||host.length>253||host.split('.').some(s=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s))||
        /(?:^|\.)(?:localhost|localdomain|local|internal|home|lan|corp|onion|arpa|invalid|metadata\.google\.internal)$/i.test(host)){
        throw rejectAddress()
    }
    u.hash=''
    return u
}

export interface PublicIO {
    resolve:(host:string)=>Promise<string[]>
    connect:(url:URL,address:string,signal:AbortSignal)=>Promise<IncomingMessage>
}
export const publicIO:PublicIO={
    resolve:async host=>(await lookup(host,{all:true,verbatim:true})).map(x=>x.address),
    connect:(url,address,signal)=>new Promise((resolve,reject)=>{
        const host=hostOf(url),secure=url.protocol==='https:'
        // Connect directly to the validated IP. No second DNS lookup, proxy,
        // pooled socket, credentials or cookies. Preserve the host for TLS.
        const get=secure?httpsGet:httpGet
        const req=get({
            hostname:address,port:secure?443:80,path:url.pathname+url.search,
            ...(secure&&!isIP(host)?{servername:host}:{}),agent:false,signal,
            headers:{Host:url.host,'Accept-Encoding':'identity',Accept:'*/*',
                'Accept-Language':'zh-CN,zh;q=0.9','User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0 Safari/537.36'},
            maxHeaderSize:32768
        },resolve)
        req.on('error',reject)
    })
}
export interface ReadOptions {
    signal?:AbortSignal
    maxBytes?:number
    timeoutMs?:number
    allowHost?:(host:string)=>boolean
}
export interface PublicResponse {url:URL;body:Buffer;type:string}
export type Reader=(input:string,options?:ReadOptions)=>Promise<PublicResponse>
const redirects=new Set([301,302,303,307,308])

// dns.lookup is not cancellable. Stop awaiting it at the shared deadline
// and never start a connection when it eventually resolves.
function abortable<T>(p:Promise<T>,signal:AbortSignal){
    signal.throwIfAborted()
    return new Promise<T>((resolve,reject)=>{
        const stop=()=>reject(signal.reason)
        signal.addEventListener('abort',stop,{once:true})
        p.then(resolve,reject).finally(()=>signal.removeEventListener('abort',stop))
    })
}
async function addresses(host:string,io:PublicIO,signal:AbortSignal){
    if(isIP(host)) return [host]
    let ips:string[]
    try{ips=await abortable(io.resolve(host),signal)}
    catch{throw new ReadFailure('域名解析失败')}
    if(!ips.length||ips.some(ip=>!publicAddress(ip))) throw rejectAddress()
    return [...new Set(ips)].sort((a,b)=>isIP(a)-isIP(b)).slice(0,3)
}

export function createReader(io:PublicIO):Reader{
    return async(input,options={})=>{
        const maxBytes=options.maxBytes??768*1024,timeoutMs=options.timeoutMs??8000
        if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>8*1024*1024||
            !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>15000) throw new ReadFailure('无效的读取上限')
        const timeout=AbortSignal.timeout(timeoutMs)
        const signal=options.signal?AbortSignal.any([timeout,options.signal]):timeout
        const visited=new Set<string>()
        let url=publicUrl(input)
        try{
            for(let hop=0;hop<=4;hop++){
                signal.throwIfAborted()
                const host=hostOf(url)
                if(options.allowHost&&!options.allowHost(host)) throw rejectAddress()
                if(visited.has(url.href)) throw new ReadFailure('网页重定向循环')
                visited.add(url.href)
                const ips=await addresses(host,io,signal)
                let response:IncomingMessage|undefined
                for(const address of ips){
                    signal.throwIfAborted()
                    try{
                        const attempt=AbortSignal.any([signal,AbortSignal.timeout(4500)])
                        response=await abortable(io.connect(url,address,attempt),attempt)
                        break
                    }catch{signal.throwIfAborted()}
                }
                if(!response) throw new ReadFailure('无法连接目标站点')
                try{
                    const status=response.statusCode??0
                    if(redirects.has(status)){
                        const next=publicUrl(response.headers.location??'',url)
                        if(url.protocol==='https:'&&next.protocol!=='https:') throw new ReadFailure('拒绝降级到不安全的链接')
                        url=next
                        continue
                    }
                    if(status<200||status>=300) throw new ReadFailure('站点返回 HTTP '+status)
                    if(!/^(identity)?$/i.test(response.headers['content-encoding']??'')) throw new ReadFailure('不支持该压缩格式')
                    const tooBig=()=>new ReadFailure('内容大小超过上限')
                    if(Number(response.headers['content-length'])>maxBytes) throw tooBig()
                    const chunks:Buffer[]=[]
                    let n=0
                    for await(const chunk of response){
                        n+=chunk.length
                        if(n>maxBytes) throw tooBig()
                        chunks.push(chunk)
                    }
                    if(!n||!response.complete) throw new ReadFailure('响应为空或不完整')
                    const type=String(response.headers['content-type']??'').split(';')[0]!.trim().toLowerCase()
                    return {url,body:Buffer.concat(chunks,n),type}
                }finally{response.destroy()}
            }
            throw new ReadFailure('网页重定向次数超过上限')
        }catch(e){
            if(signal.aborted) throw new ReadFailure(timeout.aborted?'读取超时':'读取已取消')
            if(e instanceof ReadFailure) throw e
            throw new ReadFailure('连接中断，未能读取内容')
        }
    }
}
export const safeFetch=createReader(publicIO)
