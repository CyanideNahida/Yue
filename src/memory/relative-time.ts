import {day} from '../domain/time.js'
export function relativeTime(at:number,now:number){
    const date=(n:number)=>new Date(n+28800000)
    const d=date(at),today=date(now)
    const gap=Math.floor(+today/day)-Math.floor(+d/day)
    if(gap>=0&&gap<=2) return ['今天','昨天','前天'][gap]!
    const years=today.getUTCFullYear()-d.getUTCFullYear()
    const weekday=(today.getUTCDay()+6)%7
    if(!years&&gap>weekday&&gap<=weekday+7) return '上周'+'日一二三四五六'[d.getUTCDay()]
    if(!years&&gap>0&&gap<30) return gap+' 天前'
    return (years===1?'去年 ':years?d.getUTCFullYear()+' 年 ':'')+(d.getUTCMonth()+1)+' 月 '+d.getUTCDate()+' 日'
}
