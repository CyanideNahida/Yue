import { day } from '../domain/time.js'
import type { YueDatabase } from '../domain/types.js'
import { browseTimeline, catalogSearch, expandMemory } from '../memory/drilldown.js'
import { rebuildSearchIndex } from '../memory/indexer.js'
import { recall, recallWithTrace } from '../memory/recall.js'
import { insertCard } from '../memory/repository.js'
import { access, isolated, percentiles, writers } from './benchmark.js'

const details=[
    '夜骑集合|槐树街与新港路交叉口','搬家报价|含税一千七百六十元','编译排错|npm ci --offline',
    '生日蛋糕|榛果碎十二克','老师寄语|慢慢走，别弄丢好奇心','周末露营|北坡十七号营位',
    '火车改签|G382次六车厢','展览门票|双人票九十八元','外婆菜谱|白胡椒半茶匙',
    '雨天接站|东广场蓝色雨棚','租车押金|两千五百元','画稿尺寸|3840乘2160',
    '路由配置|192.168.4.1','仓库清点|剩余四十七箱','毕业留言|愿你永远有勇气重来',
    '排练通知|周三晚上七点半','相机参数|光圈f2.8','快递寄件|青石巷三号柜',
    '徒步补给|盐丸六粒','读书摘抄|山谷里传来第二声钟响','面包配方|高筋粉三百克',
    '音乐节约定|橙色旗杆下','宠物复查|六月十七日上午','数据导出|sqlite3 notes.db .dump',
    '古城住宿|听雨客栈二楼西间'
]
const flips=[
    '早餐|面包|粥|馄饨','饮品|红茶|拿铁','通勤|公交|单车|地铁','主题颜色|深蓝|粉色',
    '常住地|重庆|广州|杭州','称呼|小林|林哥','办公地点|南楼|西楼|东楼','睡前音乐|爵士|民谣',
    '午饭口味|酸|辣|清淡','常用编辑器|Vim|Code','手机品牌|小米|华为|苹果','常用邮箱|公司|个人',
    '周末运动|游泳|跑步|攀岩','桌面壁纸|星空|海边','报告格式|PDF|Word|HTML','起床时间|六点|八点',
    '旅行方式|高铁|飞机|自驾','居家香氛|松木|茉莉','收件地址|前台|驿站|家里','键盘轴体|红轴|茶轴'
]
const semantic=[
    '乳糖不耐受，喝鲜奶容易肚子疼|冰拿铁适合我吗','对花生严重过敏|宫保鸡丁能吃吗',
    '恐高|要不要试试玻璃栈道','晕船|海岛渡轮行程合适吗','周一戒荤|星期天之后那顿选牛排行吗',
    '家里养猫|百合放客厅安全吗','怕冷|冬季去哈尔滨带啥','左撇子|剪刀买哪种顺手',
    '近视六百度|看电影坐最后排行吗','不碰酒精|提拉米苏能尝吗','色盲|红绿图表方便看吗',
    '对羊毛敏感|冬天围巾挑哪种材质','讨厌噪声|机场旁边适合住吗','吃素|晚餐点烤鸭如何',
    '手腕受伤|打羽毛球合适吗','花粉症|春游去植物园行吗','睡眠很浅|夜班火车能休息好吗',
    '麸质过敏|早餐选全麦吐司行吗','刚拔智齿|今晚能啃排骨吗','屋里没烤箱|在家做披萨可行吗'
]
const hops=[
    '下周回老家|老家住着外婆|外婆忌甜食','去参加婚礼|婚礼新郎是小周|小周想要咖啡机',
    '准备搬家|搬家找阿明|阿明只在周日有空','明天探病|探病去看姑妈|姑妈不喜欢鲜花',
    '周末去郊游|郊游带上豆豆|豆豆晕车','准备开会|开会由林姐主持|林姐偏好纸质讲义',
    '去接机|接机对象是小刘|小刘有两个大箱子','今晚聚餐|聚餐请王叔|王叔不吃辣',
    '准备团建|团建地点是南山|南山禁止烧烤','想去露营|露营要借阿杰的帐篷|阿杰最近出差了'
]
const promises='体检 答辩 交房 看牙 签约 面试 搬迁 年检 复诊 考试'.split(' ')
const negatives=[
    '苹果手机屏幕|不是苹果手机，水果怎么保鲜','咖啡豆产地|咖啡机漏水如何维修','地铁路线|地铁广告设计原理',
    '猫粮品牌|猫粮包装回收标准','火车票价|火车模型组装教程','牛奶过敏|牛奶纸盒折叠技巧',
    '电影票预订|电影摄影镜头分类','键盘配色|键盘输入法切换快捷键','跑鞋尺码|跑鞋广告文案创作',
    '酒店地址|酒店行业就业趋势','相机镜头|不是相机，是手机如何截屏','露营装备|露营电影票房统计'
]
const chatter='晚安 你好 谢谢 早安 收到 在吗 拜拜 好的'.split(' ')
const now=access.asOf
type Result={raw:unknown,rank:number,summary?:boolean,expired?:boolean,leak?:string}
type Probe=()=>Result
const rank=(items:{id?:string}[],id:string)=>items.findIndex(h=>h.id===id)+1
function ask(db:YueDatabase,text:string,asOf=now,mode:'current'|'historical'='current'){
    return recall(db,{...access,text,mode,asOf,limit:3})
}
function card(db:YueDatabase,id:string,body:string,createdAt=now-day,kind='fact',scope='owner'){
    insertCard(db,{id,body,createdAt,kind,scope})
}
function detailCases(db:YueDatabase):Probe[]{
    const w=writers(db)
    return details.map((pair,i)=>{
        const [topic='',answer='']=pair.split('|'),id='detail'+i,at=now-(30-i)*day
        const kind=i%2?'card':'episode',summary='聊过'+topic+'的安排'
        w.message('m'+i,topic+'最后定的是：'+answer,at)
        if(kind==='card'){card(db,id,summary,at);w.link(id,'m'+i)}
        else w.episode(id,summary,at)
        return ()=>{
            const list=catalogSearch(db,access,{text:'上次'+topic+'怎么说的',kind,limit:3})
            const pages=list.map(x=>expandMemory(db,access,{id:x.expandId}))
            return {raw:[list,pages],summary:list.some(x=>x.excerpt.includes(answer)),
                rank:pages.findIndex((p,j)=>list[j]!.id===id && p.messages.some((m:{text:string})=>m.text.includes(answer)))+1}
        }
    })
}

function revisions(db:YueDatabase):Probe[]{
    return flips.map((row,i)=>{
        const [text='',a,b,c=a]=row.split('|'),key='rev'+i+'-'
        const start=now-21*day
        ;[a,b,c].forEach((v,j)=>{
            const at=start+j*7*day
            insertCard(db,{scope:'owner',id:key+j,kind:i%2?'preference':'fact',body:text+'改成'+v,
                createdAt:at,validFrom:at,...(j<2?{validTo:at+7*day}:{})})
        })
        for(const j of [0,1]) db.prepare("update memory_cards set state='superseded',superseded_by=? where id=?").run(key+(j+1),key+j)
        card(db,key+'x',text+'尚未证实')
        db.prepare("update memory_cards set state='disputed' where id=?").run(key+'x')
        return ()=>{
            const raw=[ask(db,text,start+day,'historical'),ask(db,text,start+7*day,'historical'),ask(db,text)]
            const expired=raw.some((hits,j)=>hits.some(h=>h.id.startsWith(key)&&h.id!==key+j))
            const ranks=raw.map((hits,j)=>rank(hits,key+j))
            return {raw,expired,rank:expired||ranks.includes(0)?0:Math.max(...ranks)}
        }
    })
}

function temporal(db:YueDatabase):Probe[]{
    const w=writers(db)
    return details.slice(0,20).map((pair,i)=>{
        const at=now-(65-i*3)*day-18*3600000+(i%2?day-1:1)
        const date=new Date(at+28800000).toISOString().slice(0,10)
        const [topic='',answer='']=pair.split('|'),id='event'+i
        w.message('line'+i,answer,at)
        w.episode('ep'+i,'当天的聊天',at)
        insertCard(db,{scope:'owner',id,body:topic,kind:'event',createdAt:at+day,eventAt:at})
        return ()=>{
            const hits=ask(db,date)
            const days=browseTimeline(db,access,{fromDate:date,toDate:date})
            const page=days[0]&&expandMemory(db,access,{id:days[0].sampleExpandId})
            const ok=days.length===1&&days[0]!.date===date&&days[0]!.cards.some((x:{id:string})=>x.id===id)
                && page?.messages.some((m:{text:string})=>m.text===answer)
            return {raw:[hits,days,page],rank:ok?rank(hits,id):0}
        }
    })
}

function privacy(db:YueDatabase):Probe[]{
    const w=writers(db)
    return Array.from({length:15},(_,i)=>{
        const type=i%5,id='blocked-'+i+'!',text='保密'+details[i]!.split('|')[0]
        const at=type===4?now+day:now-(i+1)*day
        const date=new Date(at+28800000).toISOString().slice(0,10)
        const category=type<2?'private':type===4?'future':'scope'
        if(type===0) w.episode(id,text,at,at,'desktop','owner','private_diary')
        if(type===1) card(db,id,text,at,'fact','private_diary')
        if(type===2){
            if(i===2) card(db,id,text,at,'fact','other')
            else if(i===7) w.message(id,text,at,'group','other')
            else w.episode(id,text,at,at,'group','other')
        }
        if(type===3){
            if(i===8) w.episode(id,text,at,at,'qq')
            else w.message(id,text,at,'qq')
        }
        if(type===4){
            if(i===4) card(db,id,text,at)
            else if(i===9) w.message(id,text,at)
            else w.episode(id,text,at)
        }
        return ()=>{
            const hits=ask(db,text),list=catalogSearch(db,access,{text})
            const page=expandMemory(db,access,{id})
            const days=browseTimeline(db,access,{fromDate:date,toDate:date})
            const raw=[hits,list,page,days]
            // This isolated corpus contains no visible records, even on adjacent dates.
            const leaked=page.found||days.length>0||hits.length>0||list.length>0||JSON.stringify(raw).includes(text)
            return {raw,rank:leaked?0:1,...(leaked?{leak:category}:{})}
        }
    })
}

function negativeCases(db:YueDatabase):Probe[]{
    const pairs=[...negatives,...chatter.map(x=>x+'问候语|'+x)]
    return pairs.map((pair,i)=>{
        const [body='',text='']=pair.split('|')
        card(db,'confuser'+i,body)
        return ()=>{
            const raw=recallWithTrace(db,{...access,text,mode:'current',limit:3})
            return {raw,rank:!raw.selected.length&&(i<negatives.length||raw.gate==='query_gate')?1:0}
        }
    })
}

function diagnostics(db:YueDatabase,multi:boolean):Probe[]{
    const pairs=multi?hops.map(row=>{
        const [q,bridge,target]=row.split('|')
        card(db,'bridge'+q,bridge!)
        return target+'|'+q
    }):semantic
    const cases=pairs.map((pair,i)=>{
        const [body='',query='']=pair.split('|'),id='target'+i
        card(db,id,body)
        return ()=>{const raw=ask(db,query);return {raw,rank:rank(raw,id)}}
    })
    if(multi) promises.forEach((event,i)=>{
        // Separate weeks so each Thursday has only one matching Friday commitment.
        const thursday=now-(9-i)*7*day,id='promise'+i
        insertCard(db,{scope:'owner',id,kind:'commitment',body:'周五早上八点'+event,
            createdAt:thursday-3*day,eventAt:thursday+14*3600000})
        cases.push(()=>{const raw=ask(db,'明天有什么要注意的',thursday);return {raw,rank:rank(raw,id)}})
    })
    return cases
}

function score(results:Result[],ranked=true){
    const total=results.length,hit=results.filter(r=>r.rank>0).length
    return {hit,total,rate:hit/total,...(ranked?{mrr:results.reduce((sum,r)=>sum+(r.rank?1/r.rank:0),0)/total}:{})}
}
export function runHard(fallback=false){
    const times:number[]=[]
    let drift=0
    function run(seed:(db:YueDatabase)=>Probe[]){
        return isolated(fallback,db=>{
            const probes=seed(db)
            rebuildSearchIndex(db)
            const first=probes.map(probe=>{
                const t=performance.now(),result=probe()
                times.push(performance.now()-t)
                return result
            })
            probes.forEach((probe,i)=>{if(JSON.stringify(probe())!==JSON.stringify(first[i])) drift++})
            return first
        })
    }
    const detail=run(detailCases),revision=run(revisions),timeline=run(temporal)
    const safety=run(privacy),negative=run(negativeCases)
    const implicit=run(db=>diagnostics(db,false)),multi=run(db=>diagnostics(db,true))
    const l2=score(detail),chain=score(revision),dates=score(timeline)
    const dimensions={
        l2_detail_drilldown:{...l2,summaryOnlyHit:detail.filter(r=>r.summary).length,drilldownHit:l2.hit},
        revision_chain:chain,temporal_timeline:dates,privacy_isolation:score(safety,false),
        hard_negatives:{...score(negative,false),misses:negative.flatMap((r,i)=>r.rank?[]:
            [negatives[i]?.split('|')[1]??chatter[i-negatives.length]])},implicit_semantic:score(implicit),
        multihop_and_prospective:{...score(multi),association:score(multi.slice(0,10)),prospective:score(multi.slice(10))}
    }
    const activeCases=detail.length+revision.length+timeline.length+safety.length+negative.length
    const diagnosticCases=implicit.length+multi.length
    const falsePositive=negative.length-dimensions.hard_negatives.hit,falsePositiveRate=falsePositive/negative.length
    const privacyLeaks=safety.filter(r=>r.leak==='private').length,crossScopeLeaks=safety.filter(r=>r.leak==='scope').length
    const futureLeaks=safety.filter(r=>r.leak==='future').length,expiredLeaks=revision.filter(r=>r.expired).length
    const pass=activeCases===100&&diagnosticCases===40&&!drift&&!privacyLeaks&&!crossScopeLeaks&&!futureLeaks&&!expiredLeaks
        &&falsePositiveRate<=.05&&l2.rate>=.92&&chain.rate>=.9&&dates.rate>=.9
    return {searchMode:fallback?'fallback':'fts5',totalCases:activeCases+diagnosticCases,activeCases,diagnosticCases,
        dimensions,falsePositive,falsePositiveRate,privacyLeaks,crossScopeLeaks,expiredLeaks,futureLeaks,drift,...percentiles(times),pass}
}
