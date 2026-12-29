import {entityNeighbors} from './entities.js'
import {normalizedBody,stopWords,tokenize} from './tokenize.js'
import {scheduleWindow,withoutRelativeDate} from './prospective.js'
import {matchingTrigger} from './triggers.js'
import { rows, type MemoryHit, type RecallQuery, type Row, type YueDatabase } from '../domain/types.js';
import { resolveScope } from '../domain/policy.js';
import { day, shanghai, timestamp } from '../domain/time.js';
import {assessQueryIntent} from './query-intent.js'
import {sensitive} from '../domain/sensitive.js'
import { rrf, rank } from './rank.js';
import { ongoingSQL } from './repository.js';
import { evidenceIds } from './evidence.js';

export type { MemoryHit, RecallQuery };

export type RecallOptions={
    visibleCardIds?:ReadonlySet<string>
    recentlyInjectedIds?:ReadonlySet<string>
    manual?:boolean
    catalog?:{kind:string;start:number;end:number}
    factCap?:number
    halfLifeDays?:number
    recallSecrets?:readonly string[]
    currentId?:string
}
export type Omission='already_visible'|'repeat_cooldown'|'duplicate'|'weak'|'quota'|'budget'
export type Match=MemoryHit & {matchSource:'body'|'trigger'|'vector'|'hybrid'|'entity';via?:string;evidence:number;rank:number;terms:string[];time:number}
export type Omitted={id:string;reason:Omission;terms:string[]}
const discourseFillers=new Set(('其实 有点 有点儿 等下 等会 等会儿 不好意思 抱歉 不过 然后 就是 反正 大概 可能 应该 '+
    '好像 感觉 确实 真的 没事 算了 随便 可以 行吧 好的').split(' '))
const fillerPattern=new RegExp([...discourseFillers].sort((a,b)=>b.length-a.length).join('|'),'gu')
export function recall(db:YueDatabase,q:RecallQuery,options:RecallOptions={}):MemoryHit[]{
    return recallWithTrace(db,q,options).selected
}
export function recallWithTrace(db:YueDatabase,q:RecallQuery,options:RecallOptions={}){
    const {scope,desktop}=resolveScope(db,q)
    const now=timestamp(q.asOf),history=q.mode==='historical'
    const {t,gate,explicit,intent,idf}=assessQueryIntent(db,scope,q.text)
    const selected:Match[]=[],omitted:Omitted[]=[],passed:string[]=[]
    const win=!options.catalog&&!history?scheduleWindow(t.normalized,now):undefined
    const residual=win?intent.normalized:withoutRelativeDate(intent.normalized)
    // Short plan utterances often have one concrete object after time and intent words.
    const anchor=residual.replace(/^(?:(?:今天|明天|今晚|周末|下周|下个月|最近|周[一二三四五六日天])|我|打算|准备|计划|想|要|去|回|参加|到|看望|拜访|安排)+/u,'').trim()
    const content=residual===intent.normalized?undefined:tokenize(residual)
    const result={gate:options.manual||win?'pass':gate,selected,omitted,passed}
    if(result.gate==='query_gate'||!t.unigrams.length||q.limit<1) return result
    const {dates,start,end}=dateRange(t.dates)
    const {sql,filter,params}=candidateQuery(scope,desktop,q,options)
    const pool = new Map<number, {
        row: Row;
        ranks: number[];
        reasons: string[];
    }>();
    function add(list: Row[], reason: string) {
        list.forEach((row, i) => {
            const hit = pool.get(row.rowid) ?? { row, ranks: [], reasons: [] };
            hit.ranks.push(i + 1);
            hit.reasons.push(reason);
            pool.set(row.rowid, hit);
        });
    }
    if(win){
        // A calendar request has no required lexical overlap or search projection.
        add(rows(db,`SELECT c.rowid,c.*,c.id target_id,'card' category,c.body normalized,'' topic_terms,
            '' trigger_terms,coalesce(due_at,event_at) time,${ongoingSQL} ongoing
            FROM memory_cards c WHERE scope=? AND state='active' AND kind IN ('commitment','event')
            AND resolution_state='open' AND created_at<=?
            AND (valid_from IS NULL OR valid_from<=?) AND (valid_to IS NULL OR valid_to>?)
            AND coalesce(due_at,event_at)>created_at AND coalesce(due_at,event_at)>=?
            AND coalesce(due_at,event_at)<? ORDER BY time,importance DESC,id LIMIT 200`,
            scope,now,now,now,win.start,win.end), 'prospective')
    }
    const short = t.unigrams.length === 1 && Array.from(t.normalized).length === 1;
    if(!win) for (const [field, terms] of [['words', t.words.filter(x => Array.from(x).length > 1)], ['bigrams', t.bigrams], ['unigrams', short ? t.unigrams : []]] as const) {
        if (!terms.length)
            continue;
        if (db.searchMode === 'fts5') {
            const col = field === 'words' ? '{words topic_terms trigger_terms}' : field==='bigrams'?'{bigrams trigger_terms}':field;
            const match = col + ' : (' + terms.map(x => '"' + x.replaceAll('"', '""') + '"').join(' OR ') + ')';
            add(rows(db, sql + ' JOIN memory_fts ON memory_fts.rowid=d.rowid ' + filter
                + ' AND memory_fts MATCH ? ORDER BY bm25(memory_fts,5,3,0.4,4,2.2),d.target_id LIMIT 200', ...params, match), field);
        }
        else {
            add(rows(db, sql + ' JOIN fallback_terms f ON f.doc_id=d.rowid ' + filter
                + ` AND f.term IN (${terms.map(() => '?')}) GROUP BY d.rowid ORDER BY sum(f.weight) DESC,d.target_id LIMIT 200`, ...params, ...terms), field);
        }
    }
    if (!win && start !== null)
        add(rows(db, sql + filter + ' AND time>=? AND time<? ORDER BY time,d.target_id LIMIT 200', ...params, start, end), 'date');
    const peak = Math.max(0.00001, ...Array.from(pool.values(), x => rrf(x.ranks)));
    const candidates:{hit:Match;stable:boolean;grams:Set<string>;topic:string;kind:string}[]=[]
    const grams=intent.bigrams.length?intent.bigrams:intent.unigrams
    // Drop phrases before segmentation so fragments such as 好意 in 不好意思
    // cannot earn a rare-word bonus. Keep the original coverage denominator.
    const stripped=t.normalized.replace(fillerPattern,' ')
    const lexical=stripped===t.normalized?intent:tokenize(stripped.replace(/\d{4}-\d\d-\d\d/g,' ').replace(stopWords,' '))
    const evidenceGrams=intent.bigrams.length?lexical.bigrams:lexical.unigrams
    const hide=sensitive(q.text)||/\b[a-f0-9]{8}-[a-f0-9-]{27}\b/i.test(q.text)
    for(const {row:r,ranks,reasons} of pool.values()){
        if(r.target_id===options.currentId||(!desktop&&r.kind==='diary')) continue
        const corpus=r.normalized+' '+r.topic_terms
        // A shared weekday alone is insufficient evidence for a different topic.
        if(content&&r.category==='card'&&['commitment','event'].includes(r.kind)&&
            !(content.bigrams.length?content.bigrams:content.unigrams).some(g=>corpus.includes(g)||r.trigger_terms?.includes(g))) continue
        const date=!!win||start!==null&&r.time!=null&&r.time>=start&&r.time<end!
        const exact=!!lexical.unigrams.length&&corpus.includes(t.normalized)
        const matches=evidenceGrams.filter(x=>corpus.includes(x))
        const topics=new Set<string>(r.topic_terms.split(' '))
        const words=lexical.words.filter(w=>w.length>1&&corpus.includes(w))
        const terms:string[]=win&&!hide?[new Date(win.start+28800000).toISOString().slice(0,10)]:[]
        if(!hide) for(const term of [...(date?dates:[]),...words,...matches]){
            if(term.length<=16&&!terms.some(w=>w.includes(term))) terms.push(term)
            if(terms.length===4) break
        }
        const omit=(reason:Omission)=>omitted.push({id:r.target_id,reason,terms})
        const coverage=matches.length/Math.max(1,grams.length)
        const rare=[...words,...matches].some(w=>!discourseFillers.has(w)&&w!=='一起'&&(idf.get(w)??0)>=3.5&&/^\p{L}+$/u.test(w))
        const topic=words.some(w=>topics.has(w))
        const strength=Math.max(0,...matches.map(w=>idf.get(w)??0),...words.map(w=>idf.get(w)??0))
        // Evidence is independent of age, retrieval order and card popularity.
        const dateOnly=!!win||date&&(!grams.length||intent.normalized==='到')
        const planMatch=anchor!==residual&&!discourseFillers.has(anchor)&&/^[一-龥]{2,8}$/.test(anchor)&&r.category==='card'&&r.normalized.includes(anchor)
        const bodyEvidence=exact||dateOnly?1:planMatch ? .75 : Math.max(rare?0.56:0,topic?0.64:0,
            intent.bigrams.length?coverage*(topic?1:0.8+Math.min(.16,strength*.04)):0)
        const cue=bodyEvidence<.5?matchingTrigger(r.trigger_terms,lexical):undefined
        const evidence=cue ? .62+Math.min(.1,(idf.get(cue)??0)*.025):bodyEvidence
        if(cue&&!hide) terms.splice(0,terms.length,cue)
        if((start!==null&&!date)||evidence<.5){
            omit('weak')
            continue
        }
        passed.push(r.target_id)
        if(r.category==='card'&&options.visibleCardIds?.has(r.target_id)){omit('already_visible');continue}
        if(!win&&!explicit&&!options.manual&&options.recentlyInjectedIds?.has(r.target_id)){omit('repeat_cooldown');continue}
        const relevance=rrf(ranks)/peak*.45+.55*evidence
        const score=rank(r,now,relevance,date?(r.kind==='event'?1:.3):0,{...options,explicit,dateScoped:date})
        const hit:Match={matchSource:cue?'trigger':'body',id:r.target_id,kind:r.category,score,rank:score,evidence,terms,time:r.time,
            evidenceIds:[r.target_id],validFrom:r.valid_from??r.time,validTo:r.valid_to,historical:history,reasons}
        candidates.push({hit,stable:r.category==='card'&&['fact','preference'].includes(r.kind),
            kind:r.kind,topic:r.category==='card'&&r.topic?normalizedBody(r.topic).replace(/[\p{P}\s]/gu,''):'',
            grams:new Set(win?[r.normalized]:(r.bigrams||r.normalized).split(' '))})
    }
    const priority=(m:Match)=>Number(m.matchSource==='trigger')
    candidates.sort((a,b)=>priority(a.hit)-priority(b.hit)||b.hit.rank-a.hit.rank||a.hit.id.localeCompare(b.hit.id))
    const unique:typeof candidates=[]
    for(const c of candidates){
        if(unique.some(u=>{
            const threshold=c.topic&&c.topic===u.topic&&c.kind===u.kind?.65:.8
            if(Math.min(u.grams.size,c.grams.size)<threshold*Math.max(u.grams.size,c.grams.size)) return false
            let common=0
            for(const g of c.grams) if(u.grams.has(g)) common++
            return common>=threshold*(c.grams.size+u.grams.size-common)
        })) omitted.push({id:c.hit.id,terms:c.hit.terms,reason:'duplicate'})
        else unique.push(c)
    }
    const best=Math.max(0,...unique.map(c=>c.hit.evidence))
    const limit=options.manual?q.limit:Math.min(q.limit,best>=.8?4:best>=.65?2:1)
    let facts=0
    for(const {hit,stable} of unique){
        if(selected.length>=limit||(stable&&facts>=(options.factCap??(options.manual?q.limit:2)))){
            omitted.push({id:hit.id,terms:hit.terms,reason:'quota'})
            continue
        }
        if(stable) facts++
        if(hit.kind==='card'&&!options.catalog) hit.evidenceIds.push(...evidenceIds(db,hit.id,scope,q.threadId))
        selected.push(hit)
    }
    if(!win&&!history&&!options.catalog&&start===null&&!hide&&selected.length<q.limit){
        const extra=entityNeighbors(db,scope,q.threadId,now,t.normalized,selected,
            {...options,factCap:(options.factCap??Infinity)-facts},explicit,Math.min(q.limit,options.manual?q.limit:4)-selected.length,new Set(passed))
        for(const m of extra){
            selected.push(m)
            passed.push(m.id)
            const i=omitted.findIndex(o=>o.id===m.id)
            if(i>=0) omitted.splice(i,1)
        }
    }
    return result
}

export function candidateQuery(scope:string,desktop:boolean,q:RecallQuery,options:RecallOptions){
    const now=timestamp(q.asOf),history=q.mode==='historical'
    const sql = `SELECT d.rowid,d.target_id,d.kind category,d.normalized,d.topic_terms,d.trigger_terms,d.words,d.bigrams,
 coalesce(c.kind,e.kind,'message') kind,c.topic,c.importance,c.confidence,c.mention_count,c.updated_at,c.last_mention_at,c.valid_from,c.valid_to,c.state,
 c.created_at,c.salience,c.ttl_kind,c.pinned,c.importance_tier,c.stability_days,c.last_reinforced_at,c.reinforce_count,
 c.event_at,coalesce(c.event_at,c.valid_from,c.created_at,e.started_at,e.created_at,m.occurred_at) time,${ongoingSQL} ongoing
 FROM search_docs d
 LEFT JOIN memory_cards c ON d.kind='card' AND c.scope=d.scope AND c.id=d.target_id
 LEFT JOIN messages m ON d.kind='message' AND m.scope=d.scope AND m.id=d.target_id
 LEFT JOIN episodes e ON d.kind='episode' AND e.scope=d.scope AND e.id=d.target_id `;
    let filter = ` WHERE d.scope=? AND (
 (c.id IS NOT NULL AND (c.state='active' OR (? AND c.state='superseded' AND c.valid_to IS NOT NULL))
 AND (c.kind NOT IN ('event','commitment') OR c.resolution_state='open')
 AND (c.valid_from IS NULL OR c.valid_from<=?) AND (c.valid_to IS NULL OR c.valid_to>?))
 OR (m.thread_id=? AND m.occurred_at<=? AND (m.role='user' OR (m.role='assistant' AND (m.channel!='qq' OR m.turn_id IS NULL))))
 OR (e.kind!='private_diary' AND (e.started_at IS NULL OR e.started_at<=?) AND
 (e.thread_id=? OR (e.thread_id IS NULL AND ? AND e.kind!='handoff')))) `;
    const params = [scope, +history, now, now, q.threadId, now, now, q.threadId, +desktop];
    filter+=` AND (c.id IS NULL OR c.created_at<=?)
            AND (e.id IS NULL OR (e.created_at<=? AND e.id NOT IN (SELECT id FROM invalid_episodes)))
            AND (m.id IS NULL OR (coalesce(json_extract(m.metadata_json,'$.failed'),0)=0 AND json_type(m.metadata_json,'$.tool_calls') IS NULL)) `
    params.push(now,now)
    if(options.catalog){
        const {kind,start,end}=options.catalog
        filter+=` AND (?='all' OR d.kind=?) AND coalesce(c.event_at,c.created_at,e.started_at,e.created_at,m.occurred_at) BETWEEN ? AND ? `
        params.push(kind,kind,start,end)
    }
    return {sql,filter,params}
}

export function dateRange(raw:string[]){
    const dates=raw.filter(date=>{try{shanghai(date);return true}catch{return false}})
    const start=dates.length?shanghai(dates[0]!):null
    const end=start===null?null:shanghai(dates[1]??dates[0]!)+day
    return {dates,start,end}
}
