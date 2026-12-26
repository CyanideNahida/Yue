import {afterglowBonus} from './salience.js'
import type { Row } from '../domain/types.js'
import { retentionProfile, type RetentionOptions } from './retention.js'

export function factors(r:Row,now:number,options:RetentionOptions|number={}){
    // Only the latest reinforcement is stored. Ignore future boosts on an as-of read.
    if(r.last_reinforced_at>now && r.created_at!=null){
        r={...r,importance_tier:null,stability_days:null,last_reinforced_at:r.created_at,mention_count:0}
    }
    const profile=retentionProfile(r,now,typeof options==='number'?{halfLifeDays:options}:options)
    return {
        afterglow:afterglowBonus(r,now),
        recency:profile.retention,
        multiplier:profile.multiplier,
        tierBonus:profile.tier==='core' ? .06 : 0,
        frequency:Math.min(1,Math.log1p(r.mention_count??0)/Math.log1p(12)),
        quality:r.confidence??.4,importance:r.importance??.35,ongoing:Number(r.ongoing??0)
    }
}

export function rank(r:Row,now:number,relevance:number,temporal:number,options:RetentionOptions|number={}){
    const f=factors(r,now,options)
    const score=.42*relevance+.16*f.importance+.12*temporal+.1*f.quality+.08*f.recency+.07*f.frequency+.05*f.ongoing
    return (score+f.tierBonus+f.afterglow)*f.multiplier*(r.kind==='legacy_memory' ? .65 : 1)
}

export function rrf(ranks: number[]) { return ranks.reduce((s, n) => s + 1 / (60 + n), 0); }
