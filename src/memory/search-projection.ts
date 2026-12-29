import {syncCardEntities} from './entities.js'
import {deriveTriggers,sanitizeTriggers,triggerIndex} from './triggers.js'
import { transaction } from '../db/transaction.js';
import type { Row,YueDatabase } from '../domain/types.js';
import { tokenize, tokenizerVersion } from './tokenize.js';


export const projectCard = () => `SELECT c.scope,'card' kind,c.id,c.triggers_json,c.body,c.topic||' '||coalesce(
    (select json_extract(raw_json,'$.topicRaw') from source_records r join source_links l on r.id=l.record_id
    where l.target_kind='memory_cards' and l.target_id=c.id limit 1),'') topic
    FROM memory_cards c WHERE state IN ('active','superseded')`
// Live QQ assistant rows summarize a turn internally. Only legacy QQ assistant
// messages represent sent speech. Keep the OR grouped for appended scope/id filters.
export const searchableMessage = "(role='user' OR (role='assistant' AND (channel!='qq' OR turn_id IS NULL)))"
export const projectMessage = () => "SELECT scope,'message' kind,id,null triggers_json,body,'' topic FROM messages WHERE "+searchableMessage
export const projectEpisode = () => "SELECT scope,'episode' kind,id,null triggers_json,body,'' topic FROM episodes WHERE kind!='private_diary'"
const projections={card:projectCard,message:projectMessage,episode:projectEpisode}
export type Kind=keyof typeof projections
export function isSearchEligible(kind:Kind){
    return projections[kind]()+" AND scope IN (SELECT id FROM scopes WHERE kind IN ('owner','group','public'))"
}
export function removeSearchDocument(db:YueDatabase,scope:string,kind:Kind,id:string){
    if(scope!=='private_diary'&&db.prepare("select 1 from scopes where id=? and kind!='private_diary'").get(scope))
        db.prepare('delete from memory_vectors where scope=? and kind=? and target_id=?').run(scope,kind,id)
    // DELETE triggers FTS cleanup and cascades to fallback_terms.
    db.prepare('delete from search_docs where scope=? and kind=? and target_id=?').run(scope,kind,id)
}
export function documentWriter(db:YueDatabase){
    const doc=db.prepare('INSERT INTO search_docs(scope,kind,target_id,normalized,words,bigrams,unigrams,topic_terms,trigger_terms,tokenizer_version) VALUES(?,?,?,?,?,?,?,?,?,?)')
    const term=db.prepare('INSERT INTO fallback_terms VALUES(?,?,?)')
    return (r:Row)=>{
        const t=tokenize(r.body), topics=tokenize(r.topic).words
        const cues=r.kind==='card'?sanitizeTriggers([...sanitizeTriggers(JSON.parse(r.triggers_json)),...deriveTriggers(r.body,r.topic)]):[]
        const {column,terms:triggers}=triggerIndex(cues)
        const id=doc.run(r.scope,r.kind,r.id,t.normalized,t.words.join(' '),t.bigrams.join(' '),t.unigrams.join(' '),topics.join(' '),column,tokenizerVersion).lastInsertRowid
        for(const [x,w] of weightsFor(t,topics,triggers)) term.run(x,id,w)
    }
}
export function upsertSearchDocument(db:YueDatabase,scope:string,kind:Kind,id:string,asOf=Date.now()){
    transaction(db,()=>{
        const row=db.prepare(isSearchEligible(kind)+' AND scope=? AND id=?').get(scope,id)
        removeSearchDocument(db,scope,kind,id)
        if(row) documentWriter(db)(row)
        if(kind==='card') syncCardEntities(db,scope,id,asOf)
    })
}
export function refreshCardDocument(db:YueDatabase,scope:string,id:string,asOf=Date.now()){
    upsertSearchDocument(db,scope,'card',id,asOf)
}
function weightsFor(t: ReturnType<typeof tokenize>, topics: string[], triggers:string[]) {
    const weights = new Map<string, number>();
    for (const [terms, w] of [[t.unigrams, 0.4], [triggers,2.2], [t.bigrams, 3], [topics, 4], [t.words, 5]] as const)
        for (const x of terms)
            weights.set(x, w);
    return weights;
}

