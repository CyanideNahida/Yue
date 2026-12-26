const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
export const tokenizerVersion = 2;
const unique = (a: string[]) => [...new Set(a)];

const folded:Record<string,string>={嚨:'咙',腸:'肠',媽:'妈',調:'调',經:'经',瀉:'泻',鮮:'鲜',覺:'觉',脹:'胀'}
Array.from('還記過嗎麼時會說話裡個與後來歡愛貓龍書臺灣風車學習見約點開關門電腦體實東週歲號樂園櫻蘋藍綠紅黃雲島廣場長劉陳張買飲計畫').forEach((c,i)=>{
    folded[c]='还记过吗么时会说话里个与后来欢爱猫龙书台湾风车学习见约点开关门电脑体实东周岁号乐园樱苹蓝绿红黄云岛广场长刘陈张买饮计划'[i]!
})
export const stopWords=/已经|一下|刚才|今天|去了哪里|还记得|上次|之前|以前|聊过|请问|我们|什么|哪里|哪个|怎么|时候|发生|是否|确定|曾经|现在|[的了吗呢呀？?在是]/gu
export const normalizedBody=(text:string)=>text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ')
        .replace(/[\u3400-\u9fff]/g,c=>folded[c]??c)
        .replace(/(\d{4})年(\d{1,2})月(\d{1,2})日?/g,(_,y,m,d)=>y+'-'+m.padStart(2,'0')+'-'+d.padStart(2,'0'));
export function tokenize(text: string) {
    const normalized = normalizedBody(text),raw=normalized
    const words = Array.from(segmenter.segment(raw)).filter(s => s.isWordLike).map(s => s.segment);
    const dates = raw.match(/\d{4}-\d\d-\d\d/g) ?? [];
    const bigrams: string[] = [], unigrams: string[] = [];
    for (const run of raw.match(/[\p{L}\p{N}]+/gu) ?? []) {
        const chars = Array.from(run);
        unigrams.push(...chars);
        for (let i = 1; i < chars.length; i++)
            bigrams.push(chars[i - 1]! + chars[i]!);
    }
    return { normalized, words: unique([...words, ...dates]), bigrams: unique(bigrams), unigrams: unique(unigrams), dates };
}

export type TokenizedText = ReturnType<typeof tokenize>;
