import {tokenize} from './tokenize.js'

export function matchCenteredExcerpt(body:string,query:string,maxChars=600){
    const size=Math.max(0,Math.floor(maxChars))
    if(body.length<=size) return body
    if(size<=4) return '……'.slice(0,size)
    const q=tokenize(query),lower=body.toLowerCase()
    const terms=[query.trim().toLowerCase(),...q.words.filter(w=>w.length>1).sort((a,b)=>b.length-a.length),...q.bigrams,...q.unigrams]
    let hit=0,width=0
    for(const term of terms){
        const i=lower.indexOf(term)
        if(term&&i>=0){hit=i;width=term.length;break}
    }
    const stop=/[。！？!?\n；]/
    let a=hit,b=hit+width
    while(a>0&&!stop.test(body[a-1]!)) a--
    while(b<body.length&&!stop.test(body[b-1]??'')) b++
    const room=size-4
    const center=b-a<=room?(a+b)/2:hit+width/2
    let start=Math.max(0,Math.min(body.length-room,Math.floor(center-room/2)))
    let end=start+room
    if(!start) end+=2
    else if(end===body.length) start-=2
    if(/[\uDC00-\uDFFF]/.test(body[start]!)) start++
    if(/[\uD800-\uDBFF]/.test(body[end-1]!)) end--
    return (start?'……':'')+body.slice(start,end)+(end<body.length?'……':'')
}
