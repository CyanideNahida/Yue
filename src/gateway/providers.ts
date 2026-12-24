import type {Frame} from './vision.js'

const full=['off','low','medium','high','max'] as const
const flash=['off','low','high','max'] as const
export function efforts(id:string,model:string):readonly string[]{
    if(model.trim()==='deepseek-v4.1-flash' || id==='opencode-go') return flash
    return providers[id as keyof typeof providers]?.reasoningEfforts??full
}
export const providers = {
    'opencode-go': {reasoningEfforts:flash,baseUrl:'https://opencode.ai/inference/go/openai/v1', model:'deepseek-v4.1-flash', defaultHeaders:{'x-opencode-session':'{{session}}'}, contextWindow:1_000_000},
    deepseek: {reasoningEfforts:full,baseUrl:'https://api.deepseek.com', model:'deepseek-flash', models:['deepseek-flash','deepseek-v4-pro'], defaultHeaders:{}},
    'openai-compatible': {reasoningEfforts:full,baseUrl:'',model:'',defaultHeaders:{}},
    mock: {reasoningEfforts:full,baseUrl:'',model:'mock',defaultHeaders:{}}
}
export interface Settings {
    provider:keyof typeof providers
    model?:string
    contextWindow?:number
    baseUrl?:string
    apiKey?:string
    headers?:Record<string,string>
    reasoningEffort?:'off'|'low'|'medium'|'high'|'max'
    timeoutMs?:number
    retries?:number
    stream?:boolean
}
export interface ToolCall {id:string; type:'function'; function:{name:string;arguments:string}}
export interface Message {
    role:'user'|'assistant'|'system'|'tool'
    content:string
    images?:Frame[]
    tool_calls?:ToolCall[]
    tool_call_id?:string
}
export interface Request {
    reasoningEffort?:Settings['reasoningEffort']
    timeoutMs?:number
    messages:Message[]
    tools?:unknown[]
    signal?:AbortSignal
    session:string
    requestId:string
    purpose:'chat'|'reflection'|'compression'|'verification'|'other'
    step:number
}
export interface Reply {reasoning_content?:string; content:string; tool_calls?:ToolCall[]; usage?:Record<string,unknown>}
export interface Provider {
    contextWindow?:number
    name:string
    model:string
    retries?:number
    complete(request:Request):Promise<Reply>
}
export interface Models {provider:Provider; background?:Provider; signal?:AbortSignal}
export class MockProvider implements Provider {
    name='mock'
    model='mock'
    calls:Request[]=[]
    constructor(private respond:(r:Request)=>Reply|Promise<Reply> = r=>({
        content:r.purpose==='chat'?'收到。':JSON.stringify({facts:[],episode:'离线对话摘要',handoff:'继续上次对话',additions:[]}),
        usage:{prompt_tokens:100,prompt_cache_hit_tokens:60,completion_tokens:8}
    })){}
    async complete(r:Request){
        const {signal,...snapshot}=r
        signal?.throwIfAborted()
        this.calls.push(structuredClone(snapshot))
        return this.respond(r)
    }
}
