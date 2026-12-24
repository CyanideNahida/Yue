// Keep the on-disk original assets untouched. Normalize only at trust boundaries.
export function wellFormed(value:string){
    return value.replace(/[\uD800-\uDFFF]/gu,'\uFFFD')
}
export function clip(value:string,limit:number){
    const s=wellFormed(value)
    if(s.length<=limit) return s
    const n=Math.max(0,limit)
    return s.slice(0,n-Number(n>0&&/[\uD800-\uDBFF]/.test(s[n-1]!)))
}
export function plain(value:unknown,limit:number){
    return typeof value==='string'?clip(value.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu,' ').replace(/\s+/g,' ').trim(),limit):''
}
export function safeJson(value:unknown){
    return JSON.stringify(value,(_k,v)=>typeof v==='string'?wellFormed(v):v)
}
