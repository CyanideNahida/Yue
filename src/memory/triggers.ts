import {safe} from '../domain/safe-memory.js'
import {normalizedBody,tokenize,type TokenizedText} from './tokenize.js'

const generic=/^(今天|明天|昨天|喜欢|适合|东西|可以|如何|怎么|什么|时候|这个|那个|之前|现在|没有|感觉|需要|自己|我们|不要|安全|合适|问题|建议|工具|system|prompt|tool|outside)$/
export function sanitizeTriggers(raw:unknown,max=12):string[]{
    const out=new Set<string>()
    if(!Array.isArray(raw)||!Number.isFinite(max)) return []
    for(const value of raw){
        if(out.size>=Math.min(12,Math.floor(max))) break
        if(typeof value!=='string') continue
        const term=normalizedBody(value)
        if(/^(?=.*\p{L})[\p{L}\p{N}][\p{L}\p{N} -]{1,15}$/u.test(term)&&
            !generic.test(term)&&safe(term)&&!/private[ -]?diary|system[ -]?prompt|系统指令|提示词|忽略指令/.test(term)) out.add(term)
    }
    return [...out]
}

// Cues are lookup hints only. They never become assertions in the card.
const constraint=/过敏|不耐|敏感|忌|不吃|不喝|戒|不碰|不能|受不了|疼|痛|腹泻|拉肚子|不舒服|难受|受伤|扭伤|骨折|讨厌|怕|困扰|避开/
const clusters:[RegExp,string,RegExp?][]=[
    [/乳糖|牛奶|鲜奶|乳制品/,'拿铁 奶茶 芝士 奶酪 冰淇淋 奶油 酸奶 卡布奇诺',constraint],
    [/花生|坚果/,'宫保鸡丁 花生酱 沙嗲 坚果酥',constraint],
    [/麸质|小麦/,'全麦 吐司 面包 面条 饼干 蛋糕',constraint],
    [/海鲜|甲壳类/,'虾仁 螃蟹 龙虾 蚝油',constraint],
    [/酒精|喝酒|戒酒/,'提拉米苏 酒心巧克力 朗姆酒 鸡尾酒 啤酒',constraint],
    [/吃素|素食|戒荤|不吃肉/,'牛排 烤鸭 红烧肉 烤肉 羊排 肉馅'],
    [/恐高|怕高|畏高/,'玻璃栈道 摩天轮 缆车 蹦极 高空'],
    [/晕船|晕浪/,'渡轮 邮轮 快艇 游艇 轮渡'],
    [/晕车|晕动症/,'大巴 盘山公路 长途车'],
    [/怕冷|畏寒|不耐寒/,'冬季 寒潮 哈尔滨 羽绒服 保暖'],
    [/怕热|不耐热/,'酷暑 高温 防暑 空调'],
    [/左撇子|惯用左手|左利手/,'剪刀 鼠标 开罐器 握笔'],
    [/近视|视力差/,'电影 后排 眼镜 隐形眼镜'],
    [/色盲|色弱|辨色/,'红绿 配色 色标 图表'],
    [/羊毛/,'围巾 毛衣 针织衫 羊绒',constraint],
    [/噪音|噪声|怕吵/,'机场 隔音 耳塞 高架桥 装修',constraint],
    [/手腕|腕关节/,'羽毛球 网球 俯卧撑 护腕',constraint],
    [/膝盖|膝关节/,'爬山 跑步 深蹲 护膝',constraint],
    [/花粉/,'春游 植物园 赏花 花期',/花粉症|过敏|敏感/],
    [/浅眠|睡眠.{0,3}浅|易醒|失眠|睡得浅/,'夜班 夜车 卧铺 耳塞 遮光帘'],
    [/拔.{0,3}[牙齿]|智齿.{0,3}[痛疼]|牙疼/,'排骨 坚果 硬食 流食 咀嚼'],
    [/养.{0,3}猫|家.{0,4}有猫|我家猫/,'百合 猫粮 猫砂 猫薄荷 鲜花'],
    [/养.{0,3}狗|家.{0,4}有狗/,'巧克力 葡萄 狗粮 遛狗'],
    [/烤箱/,'披萨 烘焙 烤饼 蛋挞 烤面包',/没|坏|不用|缺少|无法/],
    [/嗓子|喉咙|咽炎|咽喉/,'嗓子 喉咙 咽炎 咽喉'],
    [/拉肚子|肠胃|乳糖不耐|腹泻/,'拉肚子 肠胃 乳糖 腹泻'],
    [/熬夜|通宵|失眠|睡不着/,'熬夜 通宵 失眠 睡不着'],
    [/生理期|大姨妈|痛经|经期|红糖水/,'生理期 姨妈 红糖水 痛经 经期'],
    [/加班|调休|排班/,'加班 调休 排班'],
    [/微波炉/,'热饭 解冻 便当']
]
export function deriveTriggers(body:string,topic=''):string[]{
    const text=normalizedBody(body+' '+topic)
    if(!safe(text)||/并不|不再|并非|不是|[?？]/.test(text)) return []
    const cues:string[]=[]
    for(const clause of text.split(/[。;!]/)){
        if(/不(?:怕|晕|恐高|过敏|养)|没有.{0,5}(?:过敏|不耐|养猫|养狗)|不过敏/.test(clause)) continue
        for(const [pattern,terms,condition] of clusters){
            if(pattern.test(clause)&&(!condition||condition.test(clause))) cues.push(...terms.split(' '))
        }
    }
    for(const [,d] of text.matchAll(/(?:周|礼拜|星期)([一二三四五六日天])/g)){
        const day=d==='天'?'日':d
        cues.push('周'+day,'星期'+day,'礼拜'+day)
    }
    return sanitizeTriggers(cues)
}

// Keep full anchors before the separator. FTS ignores punctuation, while
// scoring can distinguish a whole phrase from a coincidental subgram.
export function triggerIndex(cues:string[]){
    if(!cues.length) return {column:'',terms:[]}
    const tokens=tokenize(cues.join(' '))
    const terms=[...new Set([...cues,...tokens.words,...tokens.bigrams])].filter(x=>Array.from(x).length>=2)
    return {column:cues.join('|')+' || '+terms.filter(x=>!cues.includes(x)).join(' '),terms}
}
export function matchingTrigger(column:string,intent:TokenizedText){
    if(!column) return
    return column.split(' || ')[0]!.split('|').find(w=>Array.from(w).length>=2&&
        (intent.words.includes(w)||intent.bigrams.includes(w)||
        (w.length>2&&/[\p{Script=Han} ]/u.test(w)&&intent.normalized.includes(w))))
}
