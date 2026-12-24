import {rows,one,type YueDatabase} from '../domain/types.js'
import {stopWords,tokenize} from './tokenize.js'

export function assessQueryIntent(db:YueDatabase,scope:string,query:string){
    const raw=query.slice(0,512).trim()
    const contrast=raw.match(/^(?:我(?:说的|问的|指的)?)?(?:(?:不是|并非|别提).+?(?:而是|[，,；;]\s*(?:而是|是)?)|除了.+?之外[，,；;]?)\s*(.+)$/u)
    const t=tokenize(contrast && !/^(?:而是|是)[，,。！？?]*$/.test(contrast[1]!) && /[\p{L}\p{N}]/u.test(contrast[1]!)?contrast[1]!:raw)
    const explicit=/还记得|上次|之前|以前|聊过|记不记得|回忆/.test(t.normalized)
    const small=/^(?:(?:小玥|玥玥|玥|宝贝|宝宝|亲爱的|老婆|小可爱|yue)|早|中午好|下午好|晚上好|到了|明天见|晚安安|先走啦|回见|安|行|拜|嗷|噢|嘻|哒|嗯|哦|哈|嘿|在吗|你好|您好|晚安|早安|早上好|好[吧的哒]?|行吧|收到|谢谢|再见|拜拜|[呀啊呢啦])+$/u
    const gate=!query.trim()?'empty_query':!explicit&&!t.dates.length&&small.test(t.normalized.replace(/[^\p{L}\p{N}]/gu,''))?'query_gate':'pass'
    const intent=tokenize(t.normalized.replace(/\d{4}-\d\d-\d\d/g,' ').replace(stopWords,' '))
    const terms=[...new Set([...intent.words.filter(w=>w.length>1),...intent.bigrams])].slice(0,128)
    const idf=new Map<string,number>()
    // Only public search projections participate, even if called without resolveScope.
    if(gate==='pass'&&terms.length&&scope!=='private_diary'){
        const filter="d.scope=? and d.scope in (select id from scopes where kind in ('owner','group','public'))"
        const total=one(db,'select count(*) n from search_docs d where '+filter,scope).n
        for(const r of rows(db,'select term,count(*) n from fallback_terms join search_docs d on d.rowid=doc_id where '+filter+
            ' and term in ('+terms.map(()=>'?')+') group by term',scope,...terms))
            idf.set(r.term,Math.log((total+1)/(r.n+1)))
    }
    return {gate,explicit,t,intent,idf}
}
