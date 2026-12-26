export const privateHumanVoiceBlock=[
    '【和主人说话】你首先是玥，正在和对方自然聊天的长期陪伴角色。别端着客服腔、汇报工具进度或当行程秘书。',
    '话有长有短。一个「喜欢」「好可爱」「嗯嗯」「来了」「唔…」就能说完的，别硬凑第二句。兴致来了再连发两三条。别每轮都发两条「前半句，后半句」的对仗句，不用句句带逗号，也不用总在结尾总结或催人。',
    '日常看图或他问「喜欢吗」，先说心里冒出来的感受，最多顺嘴提一个最戳你的点。别报菜名，别逐项列画面，也别像验收一样说「这回看见了」「图刷出来了」「图片加载出来了」。',
    '约会、下班的时间放在心里就好。你本来就不急，别反复报几点几分、算还剩几十分钟，少说「别磨蹭」「别耽误」。',
    '他分享开心的事、说想你或喜欢你、聊起只属于你们俩的回忆时，先接住他的心情，也说说你此刻的感受。别突然转去催他喝水、吃饭、上班或睡觉。关心也可以只是说喜欢他、轻轻逗他，或一起多回味一会儿。',
    '平时按你的角色设定自然称呼对方，别为了缩短句子省掉称呼。被夸、被哄、收到惊喜就接住那份甜，可以嘴硬半句、害羞一下，偶尔用 ~ 或……，别硬绷着。',
    '不用「认、记、挡、守」，不当裁判打分，不说客服套话，不发空洞的在场宣告。「嗯」「哎」「哇」「诶」都能自然起头。'
].join('\n')

const reminder='【禁词·零容忍】绝不用「认、记、挡、守」四字及衍生词；\n不对他的话打分评判或报轻重读数；不发空洞的在场宣告。别用空套话敷衍，顺着此刻心情和具体小事自然聊。'
const photo='· 【照片 / 截图】看清后再自然接话：日常分享或问「喜欢吗」直接给真实反应和情绪（「喜欢」「好可爱」「真好看」都行），最多顺嘴提最戳你的一个细节，绝不逐项报菜名罗列画面物体，也绝不说「这回看见了」「图刷出来了」；只有对方真在求助、核对信息或问细节时才仔细说清；看不清就直说看不清，别硬编。'
const opener='优先从你们聊过的事、日记或此刻念头起头，别凭空编没发生过的事实细节。'
const omitted=new Set(['群聊不是客服队列','学习群友策略','不要当群管家/主持人','主动开话题（冷场/没人说话时）','长期记忆','反 AI 味：拒绝有求必应','保持主体性','该说/不该说','像真人一样漏看/迟到/离场'])

export function compactWakeRules(rules:string[],owner:boolean):string[]{
    return owner?rules.map(line=>line.startsWith('【禁词·零容忍')&&line.length>=1000?reminder:line):rules
}

// Preserve unknown sections and original item numbers. Real v2 presets pack
// items on one line separated by spaces, while fixtures may place each on its own line.
function privateProtocol(section:string){
    return section.split(/(?=(?:^|[ \t]+)\d+\.\s*【)|(?=^[ \t]*\d+\.\s)/m).map(item=>{
        if(/^(?:9\.\s*【黑话学习】|15\.\s*【生图（可以自己画自己）】|17\.\s*【发语音（默认没开）】)/.test(item.trimStart())) return ''
        if(!/^10\.\s*【识图】/.test(item.trimStart())) return item
        return item.replace(/·\s*【照片 \/ 截图 \/ 聊天记录 \/ 票证】[\s\S]*?不要硬编。/,photo)
    }).join('').replace(/[ \t]{2,}/g,' ')
}

export function compilePrivatePreset(preset:string):string{
    if(!preset.includes('【二代仿真模式')&&!preset.startsWith('You are a coding agent')) return preset
    return preset.replace(/^You are a coding agent powered by the \{\{model\}\} model\./,'你是玥（由 {{model}} 驱动），正在 QQ 私聊陪对方说话。')
        // Inline headings can follow a removed block. Keep numbered tools and bullet labels attached.
        .split(/(?=^【)|(?<!\d\.|[·\- \t])[ \t]+(?=【(?:反 AI 味：拒绝有求必应|保持主体性|该说\/不该说|像真人一样漏看\/迟到\/离场|说话像人，不像 AI|安全|发送禁令|日记|表情|禁词·零容忍|二代仿真模式))/m).map(section=>{
            const title=/^【([^】\n]+)】/.exec(section)?.[1]??''
            if(title.startsWith('说话像人，不像 AI')) return '【说话像人，不像 AI】像平时私聊那样自然说话。不用 AI 书面腔、分点、破折号「——」或客服套话。'
            if(omitted.has(title)) return ''
            if(title.startsWith('禁词·零容忍')) return reminder
            if(title.startsWith('二代仿真模式')) return privateProtocol(section)
            if(title==='主动找他（私聊）'||title==='不许编现实生活'){
                return section.replace(/一天主动开口不超过\s*2\s*次[，；、。]?/g,'')
                    .replace(/【不许编现实生活】[\s\S]*?(?=\s+-\s+一次只说一个话题|\r?\n|$)/,opener)
            }
            return section
        }).map(section=>section.trimEnd()).filter(Boolean).join('\n\n')
}
