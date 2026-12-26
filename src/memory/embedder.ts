import {resolveScope} from '../domain/policy.js'
import {transaction} from '../db/transaction.js'
import {hash} from '../domain/identity.js'
import {one,rows,type Row,type YueDatabase,type RecallQuery} from '../domain/types.js'
import {safe} from '../domain/safe-memory.js'
import {assessQueryIntent} from './query-intent.js'
import {candidateQuery,dateRange,recallWithTrace,type Match,type RecallOptions} from './recall.js'
import {rrf} from './rank.js'

export interface Embedder {
    id:string
    dimensions:number
    embed(texts:string[]):Promise<Float32Array[]>
}
export function cosineSimilarity(a:Float32Array,b:Float32Array){
    if(a.length!==b.length) throw Error('VECTOR_DIMENSIONS')
    let dot=0,left=0,right=0
    for(let i=0;i<a.length;i++){
        const x=a[i]!,y=b[i]!
        dot+=x*y
        left+=x*x
        right+=y*y
    }
    return left&&right?Math.max(-1,Math.min(1,dot/Math.sqrt(left*right))):0
}

export function quantizeInt8(vec:Float32Array){
    let peak=0
    for(const n of vec) peak=Math.max(peak,Math.abs(n))
    if(!Number.isFinite(peak)) throw Error('INVALID_EMBEDDINGS')
    const scale=peak/127
    const signed=new Int8Array(vec.length)
    if(scale) for(let i=0;i<vec.length;i++) signed[i]=Math.round(vec[i]!/scale)
    return {scale,bytes:new Uint8Array(signed.buffer)}
}
export function dequantizeInt8(bytes:Uint8Array,scale:number){
    const signed=new Int8Array(bytes.buffer,bytes.byteOffset,bytes.length)
    return Float32Array.from(signed,n=>n*scale)
}

function checkDimensions(n:number){
    if(!Number.isInteger(n)||n<1||n>4096) throw Error('INVALID_EMBEDDINGS')
}

export function createHttpEmbedder(config:{
    baseUrl:string;apiKey?:string;model:string;dimensions?:number;timeoutMs?:number;fetchImpl?:typeof fetch
}):Embedder{
    const {baseUrl,apiKey,model,dimensions=1536,timeoutMs=15000,fetchImpl=fetch}=config
    checkDimensions(dimensions)
    let url:URL
    try{url=new URL(baseUrl)}catch{throw Error('EMBEDDER_HTTP_ERROR')}
    const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname)
    if((url.protocol!=='https:'&&!(local&&url.protocol==='http:'))||
        url.username||url.password||url.search||url.hash||!model.trim())
        throw Error('EMBEDDER_HTTP_ERROR')
    url.pathname=url.pathname.replace(/\/+$/,'')+'/embeddings'
    const requested=config.dimensions
    return {id:'openai:'+hash(url.href)+':'+model,dimensions,async embed(texts){
        let response:Response
        try{
            response=await fetchImpl(url.href,{
                method:'POST',redirect:'error',signal:AbortSignal.timeout(timeoutMs),
                headers:{'Content-Type':'application/json',...(apiKey?{Authorization:'Bearer '+apiKey}:{})},
                body:JSON.stringify({model,input:texts,dimensions:requested})
            })
            if(!response.ok) throw Error()
        }catch{throw Error('EMBEDDER_HTTP_ERROR')}
        try{
            const {data}=await response.json()
            if(!Array.isArray(data)||data.length!==texts.length) throw Error()
            const vectors:Float32Array[]=[]
            for(const [i,item] of data.entries()){
                const index=item.index===undefined?i:item.index
                const v=item.embedding
                if(!Number.isInteger(index)||index<0||index>=texts.length||vectors[index]||
                    !Array.isArray(v)||v.length!==dimensions||!v.every(Number.isFinite)) throw Error()
                vectors[index]=Float32Array.from(v)
                if(!vectors[index]!.every(Number.isFinite)) throw Error()
            }
            return vectors
        }catch{throw Error('INVALID_EMBEDDINGS')}
    }}
}

async function cachedVectors(db:YueDatabase,scope:string,asOf:number,query:string,candidates:Row[],embedder:Embedder,persist=false){
    const {id,dimensions}=embedder
    checkDimensions(dimensions)
    const lookup=db.prepare(`select vec_int8,scale from memory_vectors
        where scope=? and kind=? and target_id=? and model_id=? and content_hash=? and dims=?`)
    const vectors:Float32Array[]=[]
    const missing=[{index:0,text:query,digest:''}]
    candidates.forEach((r,i)=>{
        const digest=hash(r.normalized)
        const hit=lookup.get(scope,r.category,r.target_id,id,digest,dimensions)
        if(hit?.vec_int8 instanceof Uint8Array&&hit.vec_int8.length===dimensions&&Number.isFinite(hit.scale))
            vectors[i+1]=dequantizeInt8(hit.vec_int8,Number(hit.scale))
        else missing.push({index:i+1,text:r.normalized,digest})
    })
    for(let start=0;start<missing.length;start+=128){
        const batch=missing.slice(start,start+128)
        const result=await embedder.embed(batch.map(m=>m.text))
        if(result.length!==batch.length) throw Error('INVALID_EMBEDDINGS')
        batch.forEach(({index},i)=>{
            const v=result[i]
            if(!(v instanceof Float32Array)||v.length!==dimensions||!v.every(Number.isFinite))
                throw Error('INVALID_EMBEDDINGS')
            vectors[index]=v
        })
    }
    if(persist&&missing.length>1&&!one(db,'pragma query_only').query_only) transaction(db,()=>{
        // An edit or retirement may have committed while the embedder was running.
        const save=db.prepare(`insert or replace into memory_vectors
            (scope,kind,target_id,model_id,dims,content_hash,scale,vec_int8,updated_at)
            select scope,kind,target_id,?,?,?,?,?,? from search_docs
            where scope=? and kind=? and target_id=? and normalized=?`)
        for(const {index,text,digest} of missing.slice(1)){
            const r=candidates[index-1]!
            const {scale,bytes}=quantizeInt8(vectors[index]!)
            save.run(id,dimensions,digest,scale,bytes,asOf,scope,r.category,r.target_id,text)
            // Score the same representation on both cold and warm lookups.
            vectors[index]=dequantizeInt8(bytes,scale)
        }
    })
    return vectors
}

type Options=RecallOptions & {embedder?:Embedder;minSimilarity?:number;persistVectors?:boolean}
export async function recallHybrid(db:YueDatabase,q:RecallQuery,options:Options={}){
    const {embedder,minSimilarity=.55,persistVectors=false}=options
    if(!embedder) return recallWithTrace(db,q,options)
    const {scope,desktop}=resolveScope(db,q)
    const {gate,t,explicit}=assessQueryIntent(db,scope,q.text)
    const result=recallWithTrace(db,q,gate==='pass'?options:{...options,manual:false})
    if(scope==='private_diary'||gate!=='pass'||!t.unigrams.length||q.limit<1||!safe(q.text)) return result

    const {sql,filter,params}=candidateQuery(scope,desktop,q,options)
    const {start,end}=dateRange(t.dates)
    const candidates=rows(db,sql+filter+' ORDER BY d.kind,d.target_id',...params).filter(r=>
        (start===null||(r.time>=start&&r.time<end!)) &&
        r.target_id!==options.currentId && r.kind!=='private_diary' && (desktop||r.kind!=='diary') &&
        !(r.category==='card'&&options.visibleCardIds?.has(r.target_id)) &&
        (explicit||options.manual||!options.recentlyInjectedIds?.has(r.target_id)) && safe(r.normalized))
    if(!candidates.length) return result
    const vectors=await cachedVectors(db,scope,q.asOf,t.normalized,candidates,embedder,persistVectors)
    const semantic=candidates.map((row,i)=>({row,sim:cosineSimilarity(vectors[0]!,vectors[i+1]!)}))
        .filter(x=>x.sim>=minSimilarity).sort((a,b)=>b.sim-a.sim)
    if(!semantic.length) return result

    const fused=new Map<string,{hit:Match;ranks:number[]}>()
    result.selected.forEach((hit,i)=>fused.set(hit.kind+':'+hit.id,{hit,ranks:[i+1]}))
    semantic.forEach(({row:r,sim},i)=>{
        const key=r.category+':'+r.target_id
        const prev=fused.get(key)
        if(prev){
            prev.ranks.push(i+1)
            prev.hit.matchSource='hybrid'
            prev.hit.reasons.push('vector')
        }else{
            fused.set(key,{ranks:[i+1],hit:{id:r.target_id,kind:r.category,score:0,rank:0,evidence:sim,
                terms:[],time:r.time,validFrom:r.valid_from??r.time,validTo:r.valid_to,historical:q.mode==='historical',
                evidenceIds:[r.target_id],matchSource:'vector',reasons:['vector']}})
        }
    })
    const ordered=Array.from(fused.values(),({hit,ranks})=>({...hit,rank:rrf(ranks),score:rrf(ranks)}))
        .sort((a,b)=>b.rank-a.rank)
    const stable=new Set(candidates.filter(r=>r.category==='card'&&['fact','preference'].includes(r.kind)).map(r=>r.target_id))
    let facts=0
    const selected=ordered.filter(m=>!stable.has(m.id)||facts++<(options.factCap??(options.manual?q.limit:2)))
        .slice(0,options.manual?q.limit:Math.min(4,q.limit))
    const ids=new Set(selected.map(h=>h.id))
    return {...result,selected,passed:[...new Set([...result.passed,...ids])],
        omitted:result.omitted.filter(o=>!ids.has(o.id))}
}
