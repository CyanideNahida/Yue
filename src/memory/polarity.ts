const negative=/不再|不喜欢|不爱|讨厌|不吃|不喝|戒掉|取消|不想|不愿|不碰|hate|dislike|no longer|don't|do not|quit|stopped|cancel/i
const positive=/喜欢|爱喝|爱吃|吃|喝|爱|计划|预约|安排|使用|在用|like|love|drink|eat|enjoy|booked/i
const change=/改喝|改吃|搬到|换成|改成|moved to|switched to/i
function parse(text:string){
    text=text.replace(/(?:不太|不怎么|不大|不是很|没那么|没有那么|没多么)(喜欢|爱)/g,'不$1')
    const now=text.toLowerCase().split(/现在|如今|\bnow\b/).at(-1)!
    const sign=negative.test(now)?-1:positive.test(now)||change.test(now)?1:0
    const topic=text.toLowerCase().replace(/以前|现在|如今|已经|每天|最近|以后|很|最|了|主人|我|不愿|不碰|一直|开始|之前|不再|不喜欢|不爱|讨厌|不吃|不喝|戒掉|取消|不想|喜欢|爱|吃|喝|饮用|计划|预约|安排|使用|在用|改喝|改吃|搬到|住在|换成|改成|用|\b(i|my|the|a|now|used to|hate|dislike|no longer|don't|do not|quit|stopped|cancel|like|love|drink|eat|enjoy|booked|moved to|switched to)\b|[^\p{L}\p{N}]/gu,'')
    return {topic,sign,changed:change.test(now)}
}
export function episodic(text:string){
    return /早上|早晨|上午|中午|下午|晚上|夜里|凌晨|[早午晚中][餐饭]|[今明昨前后]天|刚才|刚刚|这次|上次|吃了|喝了|周[一二三四五六日天]|\d+月\d+日|\d{4}[-/]\d+[-/]\d+|\d+点/.test(text)
}
export function polarityConflict(a:string,b:string){
    if(episodic(a)||episodic(b)) return false
    const x=parse(a),y=parse(b)
    const statePairs=[[/住在|居住在|住址|搬到|live in/i,/搬到|搬家到|moved to/i],[/喝|drink/i,/改喝|switched to/i],[/吃|eat/i,/改吃|switched to/i]]
    if(statePairs.some(([before,after])=>before!.test(a)&&after!.test(b))&&!/他|她|朋友|父母|同事/.test(a+b)&&x.topic!==y.topic) return true
    if(x.sign*y.sign!==-1&&!y.changed) return false
    const [short,long]=[x.topic,y.topic].sort((a,b)=>a.length-b.length) as [string,string]
    return (short.length>=2||short.length===1&&short===long)&&long.includes(short)&&(short.length/long.length>=.6||/以前.*现在/.test(b)||y.changed)
}
