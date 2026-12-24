export function requestTokens(messages:unknown[],tools?:unknown[],model?:string){
    // Vision payloads are billed as image tiles, not millions of base64 characters.
    let imageTokens=0
    const text=JSON.stringify({model,messages,tools},(k,v)=>{
        if(k==='images'&&Array.isArray(v)&&v.every(i=>typeof i?.tokens==='number')){
            imageTokens+=v.reduce((sum,i)=>sum+i.tokens,0)
            return v.map(i=>i.label)
        }
        return v
    })
    return estimateTokens(text)+imageTokens
}
export interface Budget {
    contextWindow?:number; outputReserve?:number; toolReserve?:number; safetyReserve?:number
    softThreshold?:number; keepRecentTurns?:number
}
export function estimateTokens(text:string){
    const ascii=text.match(/[\x00-\x7f]/g)?.length??0
    return Math.ceil(ascii/4)+text.length-ascii
}
export const defaultContextWindow=1_000_000
export function budget(c:Budget={}){
    const usable=(c.contextWindow??defaultContextWindow)-(c.outputReserve??8192)-(c.toolReserve??8192)-(c.safetyReserve??16384)
    if(usable<=0||Object.values(c).some(n=>!Number.isSafeInteger(n)||n<0)) throw Error('INVALID_BUDGET')
    return {usable,soft:Math.floor(Math.min(c.softThreshold??120000,700000,usable*.75)),
        hard:Math.floor(usable*.92),keepRecentTurns:c.keepRecentTurns??16}
}
