import {rows,type Row,type YueDatabase} from '../domain/types.js'
import {classifyTier,type Tier} from './retention.js'

export type Salience='milestone'|'high_warmth'|'care'|'routine'
export type TtlKind='permanent'|'seasonal_30d'|'transient_3d'
type Input={kind:string;body:string;topic?:string;pinned?:boolean;importance?:number;importanceTier?:Tier;salience?:unknown;ttlKind?:unknown}

const enduring=/过敏|忌口|不喜欢|讨厌|不能吃|不要催|别催|别凶|需要温柔|不想被催|别逼我/
const relationship=/恋人|伴侣|[男女]朋友|夫妻|是我(?:的)?(?:老婆|老公)/
const care=/胃疼|胃痛|失眠|难受|不舒服|生病|发烧|头疼|疼痛|焦虑|难过|不开心|心情(?:低落|不好|很差)|低落|安慰|哄哄|温柔点/
const affection=/好开心|太开心|很开心|喜欢你|最喜欢|爱你|(?<!不)想你(?!帮|把|给|去|来|做|说|查|看)|想念你|抱抱|抱着睡|黏在一起|贴贴|光看我|老婆|老公|舍不得你|好幸福|好甜|好可爱|真漂亮/
const occasion=/圣诞|平安夜|冬至|过节|春节|情人节|中秋|除夕|纪念日|生日|跨年|私人影院|表白|告白|第一次|舍不得你|旅行|旅游|(?<!预)约会|婚礼|惊喜/
const shared=/一起|我们|咱俩|我俩|[和跟陪与向][你我他她]|你陪|你和我|我和你|相爱|定情|订蛋糕|送苹果|煮饺子/
const shortLived=/加班|上班|下班|洗碗|堵车|早饭|午饭|晚饭|早餐|午餐|晚餐|刚吃完|早睡|疲惫|疲劳|累了|好累|很累|太累|犯困|今天|今晚|明天|昨晚|昨天|刚刚|刚才|这会儿|正在|零点|凌晨|上午|下午|晚上|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|\d{4}-\d\d-\d\d/
const ongoing=/几周|两周|[一二三四五六七八九十\d]+周|这个月|下个月|最近一直|接下来一个月/

function infer({body,topic,pinned}:Input):Salience{
    const text=topic?topic+'\n'+body:body
    if(enduring.test(text)||care.test(text)) return 'care'
    if(/不想你|不爱你|不太开心|表白失败|约会取消/.test(text)) return 'routine'
    const warm=affection.test(text)
    if((occasion.test(text)&&(shared.test(text)||warm))||(pinned&&warm)) return 'milestone'
    if(warm||(/平安夜|圣诞|冬至|惊喜|订蛋糕|送苹果/.test(text)&&!/取消|没买|算了/.test(text))) return 'high_warmth'
    return 'routine'
}

export function classifySalience(input:Input):{salience:Salience;ttlKind:TtlKind}{
    const {kind,body,pinned,salience:s,ttlKind:t}=input
    const salience=s==='milestone'||s==='high_warmth'||s==='care'||s==='routine'?s:infer(input)
    const permanent=pinned||kind==='persona'||kind==='preference'||salience==='milestone'||
        classifyTier(input).importanceTier==='core'||enduring.test(body)||relationship.test(body)||
        (kind==='fact'&&salience!=='high_warmth'&&!shortLived.test(body)&&!ongoing.test(body))
    const ttlKind=permanent?'permanent':
        t==='permanent'||t==='seasonal_30d'||t==='transient_3d'?t:
        salience==='high_warmth'||ongoing.test(body)?'seasonal_30d':
        shortLived.test(body)||kind==='feeling'?'transient_3d':'seasonal_30d'
    return {salience,ttlKind}
}

const windowMs=72*3600_000
export function afterglowBonus(row:Row,now:number):number{
    const anchor=row.event_at??row.valid_from??row.created_at??row.time
    if(anchor==null||anchor>now||now-anchor>=windowMs) return 0
    const s=row.salience??(row.body?classifySalience({kind:row.kind,body:row.body,pinned:row.pinned}).salience:'routine')
    const peak=s==='milestone' ? .08 : s==='high_warmth' ? .05 : 0
    return peak*(1-(now-anchor)/windowMs)
}

// Match a complete utterance so incidental dates and unrelated questions stay on normal recall.
export function warmRetrospective(text:string){
    return /^(?:我)?(?:(?:昨天|昨晚|昨天晚上)(?:真的?)?(?:太开心了?|好开心啊?|真好|好幸福|好甜)|(?:今天|现在)?还在(?:想|回味)(?:昨天|昨晚)|还想再约一次)[呀啊啦呢吧哦~～！!。…]*$/u.test(text.trim())
}

export function ownerMoments(db:YueDatabase,scope:string,now:number,warmOnly:boolean){
    return rows(db,`select id,body,salience in ('milestone','high_warmth')
            and coalesce(event_at,valid_from,created_at) between ? and ? as warm
        from memory_cards where scope=? and scope in (select id from scopes where kind='owner')
        and state='active' and kind in ('event','feeling','preference','fact','other')
        and created_at<=? and (valid_from is null or valid_from<=?)
        and (valid_to is null or valid_to>?) and (event_at is null or event_at<=?)
        and coalesce(topic,'') not in ('日期时间','当前日期','当前时间')
        and coalesce(subject_key,'') not in ('当前日期','当前时间','今天日期','今天星期')
        and resolution_state='open' and (warm or (? and created_at>=?))
        order by warm desc,case salience when 'milestone' then 3 when 'high_warmth' then 2
            when 'care' then 1 else 0 end desc,due_at is null desc,created_at desc,id limit 2`,
        now-windowMs,now,scope,now,now,now,now,+!warmOnly,now-7*86400000)
}
