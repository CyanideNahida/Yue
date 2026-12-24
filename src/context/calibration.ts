import {one,type YueDatabase} from '../domain/types.js'
import {hash} from '../domain/identity.js'

export function recordContextSample(db:YueDatabase,key:string,s:{scope:string;threadId:string;provider:string;model:string;at:number},estimated:number,measured:number|null,count:number,prefix=estimated){
    if(!Number.isSafeInteger(estimated)||estimated<=0||measured===null||!Number.isSafeInteger(measured)||measured<estimated*.2||measured>estimated*3) return false
    const tail=estimated-prefix
    if(!Number.isSafeInteger(count)||count<=0||!Number.isSafeInteger(prefix)||prefix<=0||tail<0||tail>estimated*.4) return false
    const sample=hash(key),ratio=(measured-tail)/prefix
    if(ratio<.2||ratio>3) return false
    const previous=one(db,'select ratio from prefix_samples join context_samples using(sample_key) where sample_key=? and prefix_count=?',sample,count)
    const alpha=.25*prefix/estimated
    const ema=previous.ratio==null?ratio:previous.ratio+alpha*(ratio-previous.ratio)
    db.prepare('insert or replace into context_samples values(?,?,?,?,?,?,?,?,?)').run(sample,s.scope,s.threadId,hash(s.provider),hash(s.model),estimated,measured,count,s.at)
    db.prepare('insert or replace into prefix_samples values(?,?,?,?)').run(sample,prefix,tail,ema)
    db.exec('delete from context_samples where rowid <= (select rowid from context_samples order by rowid desc limit 1 offset 400)')
    return true
}
export function calibrateContextTokens(db:YueDatabase,key:string,localMeasuredPrefix:number,localNewDelta:number){
    const r=one(db,'select * from context_samples join prefix_samples using(sample_key) where sample_key=?',hash(key))
    const shared=Math.min(localMeasuredPrefix,r.prefix_tokens??0)
    return localMeasuredPrefix+localNewDelta+(shared?Math.round(shared*r.ratio)-shared:0)
}
