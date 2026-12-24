import {resolveScope} from '../domain/policy.js'
import {rows,type YueDatabase,type RecallQuery} from '../domain/types.js'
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

type Options=RecallOptions & {embedder?:Embedder;minSimilarity?:number}
export async function recallHybrid(db:YueDatabase,q:RecallQuery,options:Options={}){
    const {embedder,minSimilarity=.55}=options
    if(!embedder) return recallWithTrace(db,q,options)
    const {scope,desktop}=resolveScope(db,q)
    const {gate,t,explicit}=assessQueryIntent(db,scope,q.text)
    const result=recallWithTrace(db,q,gate==='pass'?options:{...options,manual:false})
    if(gate!=='pass'||!t.unigrams.length||q.limit<1||!safe(q.text)) return result

    const {sql,filter,params}=candidateQuery(scope,desktop,q,options)
    const {start,end}=dateRange(t.dates)
    const candidates=rows(db,sql+filter+' ORDER BY d.kind,d.target_id',...params).filter(r=>
        (start===null||(r.time>=start&&r.time<end!)) &&
        r.target_id!==options.currentId && r.kind!=='private_diary' && (desktop||r.kind!=='diary') &&
        !(r.category==='card'&&options.visibleCardIds?.has(r.target_id)) &&
        (explicit||options.manual||!options.recentlyInjectedIds?.has(r.target_id)) && safe(r.normalized))
    if(!candidates.length) return result
    const vectors=await embedder.embed([t.normalized,...candidates.map(r=>r.normalized)])
    if(vectors.length!==candidates.length+1||vectors.some(v=>v.length!==embedder.dimensions||!v.every(Number.isFinite)))
        throw Error('INVALID_EMBEDDINGS')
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
