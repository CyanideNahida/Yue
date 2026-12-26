import {transaction} from '../db/transaction.js'
import {day,timestamp} from '../domain/time.js'
import {one,type Row,type YueDatabase} from '../domain/types.js'

export type Tier='core'|'normal'|'ephemeral'
type Input={kind:string;importance?:number;pinned?:boolean;importanceTier?:Tier;stabilityDays?:number}
const defaults:Record<string,number>={fact:180,preference:120,commitment:90,event:21,other:14,feeling:10}

export function classifyTier({kind,importance=.5,pinned,importanceTier,stabilityDays}:Input){
    if(importanceTier!=='core'&&importanceTier!=='normal'&&importanceTier!=='ephemeral'){
        if(pinned||kind==='persona'||(['fact','preference'].includes(kind)&&importance>=.75)) importanceTier='core'
        else if(['other','feeling'].includes(kind)&&importance<.45) importanceTier='ephemeral'
        else importanceTier='normal'
    }
    if(!stabilityDays||!Number.isFinite(stabilityDays)||stabilityDays<=0)
        stabilityDays=importanceTier==='core'?365:importanceTier==='ephemeral'?10:defaults[kind]??30
    return {importanceTier,stabilityDays}
}

export type RetentionOptions={halfLifeDays?:number;explicit?:boolean;manual?:boolean;dateScoped?:boolean}
export function retentionProfile(row:Row,now:number,options:RetentionOptions={}){
    const {importanceTier:tier,stabilityDays}=classifyTier({kind:row.kind,importance:row.importance,pinned:row.pinned,
        importanceTier:row.importance_tier,stabilityDays:row.stability_days})
    const ref=row.last_reinforced_at??row.last_mention_at??row.updated_at??row.time??now
    const age=Math.max(0,now-ref)/day
    const raw=Math.pow(.5,age/(options.halfLifeDays??stabilityDays))
    const permanent=row.pinned||row.kind==='persona'
    const retention=permanent?1:tier==='core'?Math.max(.65,raw):raw
    const cold=!permanent&&tier==='ephemeral'&&raw<.35
    const multiplier=cold&&!options.manual&&!options.explicit&&!options.dateScoped ? .35 : 1
    return {tier,retention,cold,multiplier}
}

type Reinforcement={scope:string;cardId:string;at:number;reason:'user_remention'|'adopted_in_reply'}
export function reinforceCard(db:YueDatabase,{scope,cardId,at,reason}:Reinforcement){
    if(scope==='private_diary'||(reason!=='user_remention'&&reason!=='adopted_in_reply')) return false
    timestamp(at)
    return transaction(db,()=>{
        const card=one(db,`select importance_tier,stability_days,reinforce_count,
            coalesce(last_reinforced_at,last_mention_at,created_at) previous
            from memory_cards where scope=? and id=? and state='active'
            and scope in (select id from scopes where kind!='private_diary')`,scope,cardId)
        if(card.previous==null) return false
        const gap=Math.max(0,at-card.previous)/day
        const growth=gap>=1?Math.min(.6,.25+Math.log1p(gap)*.1):.05
        let stability=Math.min(3650,card.stability_days*(1+growth))
        let tier=card.importance_tier
        const count=card.reinforce_count+1
        if(tier==='normal'&&count>=3){
            tier='core'
            stability=Math.max(365,stability)
        }else if(tier==='ephemeral'&&count>=2&&gap>=1){
            tier='normal'
            stability=Math.max(45,stability)
        }
        db.prepare(`update memory_cards set importance_tier=?,ttl_kind=case when ?='core' then 'permanent' else ttl_kind end,stability_days=?,last_reinforced_at=?,reinforce_count=?
            where scope=? and id=?`).run(tier,tier,stability,Math.max(at,card.previous),count,scope,cardId)
        return true
    })
}
