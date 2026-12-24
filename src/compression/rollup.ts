import {randomUUID} from 'node:crypto'
import {hash} from '../domain/identity.js'
import {one,type Row,type YueDatabase} from '../domain/types.js'
import {estimateTokens} from '../context/budget.js'

export function invalidateEpisode(db:YueDatabase,id:string){
    db.prepare("insert or ignore into invalid_episodes select id from episodes where id=? and kind='conversation'").run(id)
}
export function boundedHistory(db:YueDatabase,scope:string,thread:string,at:number,items:Row[]){
    const list=items.map(s=>{
        const prior=one(db,'select * from episode_rollups where id=?',s.id)
        const origin=prior.id?prior:one(db,"select * from episodes where scope=? and thread_id=? and kind='conversation' and content_hash=? order by (id=(select episode_id from segment_episode where segment_id=?)) desc,abs(created_at-?) limit 1",scope,thread,s.content_hash,s.id,s.created_at)
        return {...s,through_seq:s.through_seq,id:s.id,body:String(s.body),tokens:Number(s.token_estimate),origin:origin.id??s.id,
            kind:prior.id?'rollup':origin.id?'episode':'segment',level:prior.level??1,count:prior.source_count??1,
            start:origin.period_start??origin.started_at??origin.created_at??s.created_at,end:origin.period_end??origin.ended_at??origin.created_at??s.created_at,rev:prior.source_revision??s.content_hash}
    })
    while(list.length>8||list.reduce((n,s)=>n+s.tokens,0)>12000){
        const chunk=list.splice(0,Math.min(4,list.length))
        const level=chunk.some(s=>s.level>1)?3:2
        const id=randomUUID(),start=Math.min(...chunk.map(s=>s.start)),end=Math.max(...chunk.map(s=>s.end))
        const seen=new Set<string>()
        const groups=chunk.map(s=>{
            const lines=s.body.replace(/^(长期|阶段)回顾\n/,'').split(/\r?\n/).map(x=>x.trim()).filter(x=>{
                if(!x||seen.has(x)) return false
                seen.add(x)
                return true
            })
            // One line per original summary. Keep both ends of long points.
            const weight=s.count+Math.min(s.count,Math.sqrt(Math.max(0,s.end-s.start)/86400000))
            return {weight,lines:s.kind==='rollup'?lines:[lines.join(' · ')]}
        })
        const total=groups.reduce((n,g)=>n+g.weight,0)
        const points=groups.flatMap(({weight,lines})=>{
            const width=Math.max(1,Math.floor(1800*weight/total/lines.length))
            return lines.map(line=>{
                const chars=Array.from(line)
                if(chars.length<=width) return line
                if(width<4) return chars.slice(0,width).join('')
                const half=Math.floor(width/2)
                return chars.slice(0,half).join('')+'…'+chars.slice(half+1-width).join('')
            })
        })
        // Once even one character per line exceeds the budget, sample across the entire timeline.
        const compact=points.length<=1800?points:Array.from({length:1800},(_,i)=>points[Math.round(i*(points.length-1)/1799)])
        const body=(level===3?'长期回顾':'阶段回顾')+'\n'+compact.join('\n')
        const tokens=estimateTokens(body),count=chunk.reduce((n,s)=>n+s.count,0)
        const rev=hash(JSON.stringify(chunk.map(s=>[s.origin,s.rev])))
        db.prepare("insert into episode_rollups values(?,?,?,?,?,?,?,?,?,?,?,'active')").run(id,scope,thread,level,start,end,body,tokens,count,rev,at)
        for(const s of chunk) db.prepare('insert or ignore into episode_rollup_sources values(?,?,?,?)').run(id,s.kind,s.origin,s.rev)
        db.prepare("insert into segments values(?,?,?,'episode',?,?,'v032',?,null,?,?)").run(id,scope,thread,body,hash(body),tokens,chunk.at(-1)!.through_seq,at)
        list.unshift({...chunk.at(-1)!,id,body,tokens,origin:id,kind:'rollup',level,count,start,end,rev})
    }
    return list.map(s=>s.id)
}
