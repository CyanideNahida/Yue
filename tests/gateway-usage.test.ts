import test from 'node:test'
import assert from 'node:assert/strict'
import {memory} from './helpers.js'
import {shanghai} from '../src/domain/time.js'
import {parseUsage,peakMultiplier,getUsageSummary,recordUsage} from '../src/gateway/usage.js'
import {MockProvider} from '../src/gateway/providers.js'
import {request,GatewayError,parseSSE,createProvider} from '../src/gateway/client.js'

test('cache buckets, reasoning and absent metrics',()=>{
    assert.deepEqual(parseUsage({prompt_tokens:10,prompt_tokens_details:{cached_tokens:6},completion_tokens_details:{reasoning_tokens:2}}),
        {input:10,hit:6,miss:4,write:null,output:null,reasoning:2})
    assert.equal(parseUsage({input_tokens:10,cache_read_input_tokens:20,cache_creation_input_tokens:4}).input,34)
    assert.equal(parseUsage({prompt_tokens:3}).miss,null)
    assert.equal(parseUsage({cached_tokens:2}).hit,2)
})
test('both ledger keys, identical flash tariffs, Beijing intervals',t=>{
    const db=memory(t),at=shanghai('2026-12-21','09:00')
    assert.deepEqual([0,3,5,9,24*5].map(h=>peakMultiplier(at+h*3600000)),[2,1,2,1,1])
    const e={scope:'s',threadId:'t',provider:'deepseek',model:'deepseek-flash',requestId:'r',turnId:'1',step:0,attempt:0,purpose:'chat' as const,at,
        usage:{prompt_tokens:100,prompt_cache_hit_tokens:50,completion_tokens:10}}
    recordUsage(db,e)
    assert.equal(recordUsage(db,{...e,turnId:'2'}),0)
    assert.equal(recordUsage(db,{...e,requestId:'x'}),0)
    recordUsage(db,{...e,model:'deepseek-v4.1-flash',turnId:'2',requestId:'x'})
    const s=getUsageSummary(db,{scope:'s'})
    assert.equal(s.calls,2)
    assert.equal(s.costCny,.000284)
    recordUsage(db,{...e,provider:'opencode-go',model:'OpenCode-Go/DeepSeek-V4.1-Flash',turnId:'3',requestId:'y'})
    recordUsage(db,{...e,provider:'mock',model:'mock',turnId:'4',requestId:'z'})
    const mixed=getUsageSummary(db,{scope:'s'})
    assert.equal(mixed.costCny,null)
    assert.equal(mixed.knownCostCny,.000426)
    assert.equal(mixed.pricedCalls,3)
    assert.equal(mixed.unpriced,1)
    assert.equal(s.cacheHitRate,.5)
    assert.equal(getUsageSummary(db,{scope:'s',until:at}).calls,0)
})
test('retry uses a fresh id, abort prevents dispatch',async t=>{
    const db=memory(t),p=Object.assign(new MockProvider(()=>{if(p.calls.length===1) throw new GatewayError('RATE_LIMIT');return {content:'ok'}}),{retries:1})
    const q={scope:'s',threadId:'t',turnId:'t1',asOf:2,step:0,purpose:'chat' as const,messages:[]}
    await request(db,p,q)
    assert.notEqual(p.calls[0]!.requestId,p.calls[1]!.requestId)
    assert.equal(getUsageSummary(db,{scope:'s'}).calls,2)
    await assert.rejects(request(db,p,{...q,signal:AbortSignal.abort()}),/ABORTED/)
})
test('SSE split UTF-8 and tool arguments, usage trailer',async t=>{
    const data=[{choices:[{delta:{content:'玥',tool_calls:[{index:0,id:'x',function:{name:'f',arguments:'{'}}]}}]},
        {choices:[{delta:{tool_calls:[{index:0,function:{arguments:'}'}}]}}]},{choices:[],usage:{cached_tokens:7}}]
    const bytes=Buffer.from(data.map(v=>'data: '+JSON.stringify(v)+'\r\n\r\n').join('')+'data: [DONE]\n\n')
    const p=new MockProvider(()=>parseSSE(new Response(new ReadableStream({start(c){
        for(const byte of bytes)c.enqueue(Uint8Array.of(byte))
        c.close()
    }}))))
    const result=await request(memory(t),p,{scope:'s',threadId:'t',turnId:'1',asOf:0,purpose:'chat',step:0,messages:[]})
    assert.equal(result.content,'玥')
    assert.equal(result.tool_calls?.[0]?.function.arguments,'{}')
    assert.equal(result.usage?.cached_tokens,7)
})
test('offline transport checks headers and strips upstream errors',async t=>{
    const db=memory(t)
    const p=new MockProvider(r=>createProvider({provider:'opencode-go',apiKey:'token-value'},async(_,init)=>{
        assert.equal(new Headers(init?.headers).get('x-opencode-session'),'t')
        return new Response('token-value',{status:403})
    }).complete(r))
    await assert.rejects(request(db,p,{scope:'s',threadId:'t',turnId:'1',asOf:0,purpose:'chat',step:0,messages:[]}),{message:'AUTH'})
})
test('nonstream compatible tool response and custom headers, no network',async t=>{
    const db=memory(t)
    const provider=new MockProvider(r=>createProvider({provider:'openai-compatible',baseUrl:'https://offline.invalid',model:'fixture',reasoningEffort:'max',
        headers:{'x-model':'test'}},async(url,init)=>{
            assert.equal(JSON.parse(String(init?.body)).reasoning_effort,'max')
            assert.equal(url,'https://offline.invalid/chat/completions')
            assert.equal(new Headers(init?.headers).get('x-model'),'test')
            assert.equal(new Headers(init?.headers).get('x-request-id'),r.requestId)
            return Response.json({choices:[{message:{content:null,tool_calls:[{id:'t',type:'function',function:{name:'diary_read',arguments:'{}'}}]}}]})
        }).complete(r))
    const reply=await request(db,provider,{scope:'s',threadId:'t',turnId:'1',asOf:0,purpose:'chat',step:0,messages:[]})
    assert.equal(reply.tool_calls?.[0]?.function.name,'diary_read')
})
