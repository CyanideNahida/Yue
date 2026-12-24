import {randomUUID} from 'node:crypto'
import {safeJson} from '../domain/safe-text.js'
import {wireMessages} from './vision.js'
import type {Row,YueDatabase} from '../domain/types.js'
import {efforts,providers,MockProvider,type Settings,type Request,type Reply,type Provider,type ToolCall} from './providers.js'
import {executionCode} from '../ops/execution-archive.js'
import {recordUsage} from './usage.js'

export const truncatedReasoning='…（思考内容已截断）'
// Keep the beginning so a split credential cannot reappear at a sliding boundary.
export const reasoningLimit=16384
export function appendReasoning(previous:string,delta:string){
    if(previous.length>reasoningLimit) return previous
    if(previous.length+delta.length<=reasoningLimit) return previous+delta
    return (previous+delta.slice(0,reasoningLimit-previous.length)).replace(/[\uD800-\uDBFF]$/,'')+truncatedReasoning
}

export class GatewayError extends Error {}
function checked(m:Row,usage?:Row):Reply{
    const calls=m?.tool_calls
    if((typeof m?.content!=='string'&&!calls?.length) || (calls!=null && (!Array.isArray(calls)||calls.some(c=>
        !c?.id||typeof c.function?.name!=='string'||typeof c.function.arguments!=='string'))))
        throw new GatewayError('INVALID_RESPONSE')
    return {...(typeof m.reasoning_content==='string'?{reasoning_content:appendReasoning("",m.reasoning_content)}:{}),content:m.content??'',...(calls?.length?{tool_calls:calls}:{}),...(usage?{usage}:{})}
}
export interface StreamEvents {onDelta?:(text:string)=>void;onReasoning?:(text:string)=>void}
export async function parseSSE(response:Response,events:StreamEvents={}):Promise<Reply>{
    if(!response.body) throw new GatewayError('EMPTY_STREAM')
    const calls:ToolCall[]=[]
    let thoughts='',buffer='',content='',usage:Row|undefined,finished=false
    function event(block:string){
        const data=block.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n')
        if(!data) return
        if(data.trim()==='[DONE]') return true
        const value=JSON.parse(data)
        if(value.error) throw new GatewayError('STREAM_ERROR')
        usage=value.usage??usage
        const choice=value.choices?.[0],delta=choice?.delta
        if(choice?.finish_reason) finished=true
        const reasoning=delta?.reasoning_content??delta?.reasoning
        if(typeof reasoning==='string'&&reasoning) {thoughts=appendReasoning(thoughts,reasoning);events.onReasoning?.(reasoning)}
        if(typeof delta?.content==='string'&&delta.content) events.onDelta?.(delta.content)
        content+=delta?.content??''
        for(const t of delta?.tool_calls??[]){
            if(!Number.isInteger(t.index)||t.index<0||t.index>128) throw new GatewayError('INVALID_RESPONSE')
            const c=calls[t.index]??={id:'',type:'function',function:{name:'',arguments:''}}
            c.id+=t.id??''
            c.function.name+=t.function?.name??''
            c.function.arguments+=t.function?.arguments??''
        }
    }
    const result=()=>checked({reasoning_content:thoughts,content,tool_calls:Array.from(calls)},usage)
    const decoder=new TextDecoder()
    for await(const chunk of response.body){
        buffer+=decoder.decode(chunk,{stream:true})
        const blocks=buffer.split(/\r?\n\r?\n/)
        buffer=blocks.pop()!
        for(const block of blocks) if(event(block)) return result()
    }
    if(!event(buffer+decoder.decode())&&!finished) throw new GatewayError('TRUNCATED_STREAM')
    return result()
}
export function createProvider(s:Settings,transport:typeof fetch=fetch,events:StreamEvents={}):Provider{
    if(s.provider==='mock') return new MockProvider()
    const preset=providers[s.provider], model=s.model??preset.model, url=s.baseUrl??preset.baseUrl
    if(!model||!url) throw new GatewayError('INVALID_CONFIG')
    return {name:s.provider,model,...(s.contextWindow?{contextWindow:s.contextWindow}:'contextWindow' in preset?{contextWindow:preset.contextWindow}:{}),retries:s.retries??0,async complete(r){
        const rawEffort=s.reasoningEffort==='off'?'off':(r.reasoningEffort??s.reasoningEffort)
        const supported=efforts(s.provider,model)
        const effort=!rawEffort||supported.includes(rawEffort)?rawEffort:
            rawEffort==='off'?(supported.includes('low')?'low':s.reasoningEffort):'high'
        const timeout=AbortSignal.timeout(r.timeoutMs??s.timeoutMs??90000)
        const signal=r.signal?AbortSignal.any([r.signal,timeout]):timeout
        try{
            const headers=new Headers({'content-type':'application/json',...preset.defaultHeaders,...s.headers})
            headers.forEach((v,k)=>headers.set(k,v.replaceAll('{{session}}',encodeURIComponent(r.session))))
            headers.set('x-request-id',r.requestId)
            if(s.apiKey) headers.set('authorization','Bearer '+s.apiKey)
            const res=await transport(url.replace(/\/+$/,'')+'/chat/completions',{method:'POST',headers,signal,redirect:'error',
                body:safeJson({model,messages:wireMessages(r.messages),tools:r.tools,reasoning_effort:effort,
                    stream:!!s.stream,stream_options:s.stream?{include_usage:true}:undefined})})
            if(!res.ok) throw new GatewayError(res.status===429?'RATE_LIMIT':res.status>=500?'UPSTREAM':
                [401,403].includes(res.status)?'AUTH':'BAD_REQUEST')
            if(s.stream&&!res.headers.get("content-type")?.includes("application/json")) return await parseSSE(res,r.purpose==="chat"?events:{})
            const json=await res.json() as Row
            return checked(json?.choices?.[0]?.message,json?.usage)
        }catch(e){
            if(e instanceof GatewayError && /^(AUTH|RATE_LIMIT|UPSTREAM|BAD_REQUEST|INVALID_RESPONSE|TRUNCATED_STREAM|EMPTY_STREAM|STREAM_ERROR)$/.test(e.message)) throw e
            throw new GatewayError(r.signal?.aborted?'ABORTED':timeout.aborted?'TIMEOUT':e instanceof SyntaxError?'INVALID_RESPONSE':'NETWORK')
        }
    }}
}
export async function request(db:YueDatabase,p:Provider,q:Omit<Request,'requestId'|'session'>&{
    scope:string;threadId:string;turnId:string;asOf:number;cacheSession?:string
},diagnostic?:{handoffHash?:string;nodeHash:string;prefixHash:string;throughSeq:number;estimated:number;prefixCount:number;prefixTokens:number}){
    for(let attempt=0;;attempt++){
        if(q.signal?.aborted) throw new GatewayError('ABORTED')
        const requestId=randomUUID()
        const entry={...q,...diagnostic,requestId,provider:p.name,model:p.model,attempt,at:q.asOf}
        let result:Reply
        const start=Date.now()
        try{
            result=await p.complete({...q,requestId,session:q.cacheSession??q.threadId})
        }catch(e){
            recordUsage(db,entry)
            const error=e instanceof GatewayError && /^[A-Z_]+$/.test(e.message)?e:new GatewayError('PROVIDER_ERROR')
            if(q.purpose!=='chat') db.prepare('insert or replace into kv values(?,?,?,1,?)')
                .run(q.scope,'maintenance.failure.'+q.purpose+'.'+q.threadId,JSON.stringify({
                    code:executionCode(error.message)||'PROVIDER_ERROR',durationMs:Date.now()-start
                }),Date.now())
            if(attempt<(p.retries??0)&&['NETWORK','UPSTREAM','TIMEOUT','RATE_LIMIT'].includes(error.message)) continue
            throw error
        }
        recordUsage(db,{...entry,...(result.usage?{usage:result.usage}:{})})
        return result
    }
}

export async function listModels(s:Settings):Promise<string[]>{
    const signal=AbortSignal.timeout(15000)
    try{
        const url=(s.baseUrl||providers[s.provider].baseUrl).replace(/\/+$/,'')+'/models'
        const res=await fetch(url,{signal,redirect:'error',headers:s.apiKey?{Authorization:'Bearer '+s.apiKey}:{}})
        if(!res.ok) throw new GatewayError([401,403].includes(res.status)?'AUTH':'UPSTREAM')
        const {data}=await res.json() as Row
        if(!Array.isArray(data)) throw new GatewayError('INVALID_RESPONSE')
        const ids=data.map(x=>typeof x?.id==='string'?x.id.trim():'').filter(id=>id&&(!s.apiKey||!id.includes(s.apiKey)))
        return [...new Set<string>(ids)].sort()
    }catch(e){
        if(e instanceof GatewayError) throw e
        throw new GatewayError(signal.aborted?'TIMEOUT':'NETWORK')
    }
}
