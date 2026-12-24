import { buildContext } from '../context/builder.js'
import { day } from '../domain/time.js'
import { one } from '../domain/types.js'
import { browseTimeline, catalogSearch, expandMemory } from '../memory/drilldown.js'
import { rebuildSearchIndex } from '../memory/indexer.js'
import { recall } from '../memory/recall.js'
import { insertCard } from '../memory/repository.js'
import { access, isolated, millis, percentiles, writers } from './benchmark.js'

const topics='咖啡豆 通勤车 健身房 露营地 烘焙课 电影票 猫粮 跑鞋 机械键盘 耳机 民宿 眼镜 午餐 雨伞 书架 外套 摄影展 瑜伽垫 绿植 台灯'.split(' ')
const now=access.asOf
const code=(i:number)=>(Math.imul(i+100,2654435761)>>>0).toString(36).padStart(6,'0')
function benchmark(size:number){
    return isolated(false,db=>{
        const w=writers(db)
        const roll=db.prepare("insert into episode_rollups values(?,'owner','desktop',2,?,?,?,20,10,'v1',?,'active')")
        const start=performance.now()
        db.exec('begin')
        const step=Math.floor(365*day/size)
        for(let i=0;i<size;i++){
            const at=now-(size-i)*step
            const topic=topics[i%topics.length]!
            w.message('m'+i,`帮我记一下，${topic}的预算是${80+i%500}元，归到 ${code(i)}`,at)
            insertCard(db,{scope:'owner',id:'c'+i,kind:i%3?'event':'preference',createdAt:at,
                body:`${code(i)} ${topic}预算 ${80+i%500} RMB`})
            w.link('c'+i,'m'+i)
            if(i%10===9) w.episode('e'+i,'讨论了采购清单和'+topic,at-9*step,at)
            if(i%100===99) roll.run('r'+i,at-99*step,at,'整理近期家庭消费记录和'+topic,at)
        }
        db.exec('commit')
        const seeded=performance.now()
        const {documents}=rebuildSearchIndex(db)
        // Include planner statistics in the offline index-build cost.
        db.exec('ANALYZE')
        const indexMs=millis(performance.now()-seeded)
        const dbBytes=one(db,'pragma page_count').page_count*one(db,'pragma page_size').page_size
        function measure(fn:(i:number,n:number)=>boolean){
            const samples=[]
            for(let n=0;n<48;n++){
                const i=Math.floor((n+.5)*size/48)
                const t=performance.now()
                const ok=fn(i,n)
                samples.push(performance.now()-t)
                if(!ok) throw Error('EMPTY_BENCHMARK_RESULT')
            }
            return percentiles(samples)
        }
        const query=(i:number,n:number)=>n%3?code(i):topics[i%topics.length]!
        return {size,documents,dbBytes,seedMs:millis(seeded-start),indexMs,queriesPerApi:48,
            recall:measure((i,n)=>recall(db,{...access,text:query(i,n),mode:'current',limit:4}).length>0),
            catalogSearch:measure((i,n)=>catalogSearch(db,access,{text:query(i,n)}).length>0),
            expandMemory:measure((i,n)=>expandMemory(db,access,{id:n%3===0?'c'+i:n%3===1?'m'+i:'e'+(Math.floor(i/10)*10+9)}).found),
            browseTimeline:measure(i=>browseTimeline(db,access,{toDate:new Date(now-(size-i)*step+28800000).toISOString().slice(0,10)}).length>0)}
    })
}

export function noise(chatter=3000){
    return isolated(false,db=>{
        topics.forEach((topic,i)=>insertCard(db,{id:'core'+i,scope:'owner',kind:i%2?'fact':'preference',
            createdAt:now-365*day,importance:.9,body:topic+'长期预算上限为'+(200+i)+'元'}))
        for(let i=0;i<chatter;i++){
            insertCard(db,{id:'noise'+i,scope:'owner',kind:'other',importance:.25,
                createdAt:now-(i%365)*day,body:`今天路过店里看了${topics[i%20]}，标价${i+10}元，先逛逛`})
        }
        rebuildSearchIndex(db)
        db.exec('ANALYZE')
        const hit=topics.filter((text,i)=>recall(db,{...access,text,mode:'current',limit:3}).some(h=>h.id==='core'+i)).length
        return {days:365,chatter,hit,total:topics.length,coreHitAt3:hit/topics.length}
    })
}

export function prefix(){
    return isolated(false,db=>{
        const w=writers(db)
        topics.forEach((topic,i)=>w.message('msg'+i,'上次挑选'+topic+'用了半天',now-(20-i)*3600000))
        rebuildSearchIndex(db)
        let previous='',prefixDriftCount=0
        const distinct=new Set<string>()
        const labels=new Set<string>()
        for(let i=0;i<100;i++){
            const input=i%5===4?'晚安':topics[(i*7)%20]!
            const {view,hits}=buildContext(db,{...access,target:'desktop',input,asOf:now+i*3*3600000})
            if(previous && previous!==view.prefixHash) prefixDriftCount++
            previous=view.prefixHash
            for(const hit of hits){
                distinct.add(hit.id)
                labels.add(hit.timeLabel)
            }
        }
        if(!previous||distinct.size<2||labels.size<2) throw Error('STATIC_RECALL')
        return {turns:100,distinctHits:distinct.size,timeLabels:labels.size,prefixDriftCount,prefixStabilityRate:1-prefixDriftCount/99}
    })
}

export function runScale(sizes=[1000,10000]){
    if(!sizes.length||new Set(sizes).size!==sizes.length||sizes.some(n=>![1000,10000,50000].includes(n)))
        throw Error('INVALID_SIZES')
    const scales=sizes.map(benchmark)
    const audit=prefix()
    return {searchMode:'fts5',scales,noise:noise(),...audit,pass:audit.prefixDriftCount===0 &&
        scales.every(s=>s.size!==10000||s.recall.p95ms<50&&s.expandMemory.p95ms<50)}
}
