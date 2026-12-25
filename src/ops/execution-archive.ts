import {mkdirSync,readFileSync,writeFileSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {hash} from '../domain/identity.js'
import type {Row} from '../domain/types.js'

const path=(dir:string,id:string)=>join(dir,'logs','executions',hash(id)+'.jsonl')
const codes=new Set(['V2_02_FORBIDDEN','V2_03_UNSAFE','V2_04_INVALID_ARGUMENTS','READ_GAP','PRE_SLEEP_WAIT','DELIVERY_BLOCKED','BATCH_REJECTED','NEW_MESSAGES_ARRIVED','SESSION_MISSING','SESSION_MISMATCH','TARGET_MISMATCH','WRONG_SESSION_KEY','TOOL_DENIED','IMAGE_READ_FAILED','TIMEOUT','NETWORK','TOOL_LIMIT','STICKER_PAGE_LIMIT','RATE_LIMIT','AUTH','BAD_REQUEST','UPSTREAM','INVALID_RESPONSE','TRUNCATED_STREAM','EMPTY_STREAM','STREAM_ERROR','PROVIDER_ERROR'])
export function executionCode(value:unknown){
    if(typeof value!=='string') return ''
    if(codes.has(value)) return value
    if(/^READ_GAP\b/.test(value)) return 'READ_GAP'
    if(/^PRE_SLEEP_WAIT\b/.test(value)) return 'PRE_SLEEP_WAIT'
    if(value==='V2-02') return 'V2_02_FORBIDDEN'
    if(value==='V2-03') return 'V2_03_UNSAFE'
    if(/^(V2-04|INVALID_ARGUMENTS|UNEXPECTED_FIELD)$/.test(value)) return 'V2_04_INVALID_ARGUMENTS'
    if(/^(DENIED|TOOL_UNAVAILABLE|ACCESS_DENIED)$/.test(value)) return 'TOOL_DENIED'
    return ''
}
function summary(r:Row){
    const number=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0?n:0
    return {at:number(r.at),step:number(r.step),durationMs:number(r.durationMs),
        tool:typeof r.tool==='string'&&/^(?:模型|回合|inspect_execution|memory_(?:search|read|append|expand|timeline)|card_write|handoff_write|link_read|web_search|qq_(?:send_(?:message|burst|poke|sticker)|reply|poke|mark_read|social_state|wait_for_messages|set_wake_config|list_stickers|get_(?:prompt|unread_messages|recent_messages|my_recent_messages|message_detail|message_images|forward_msg|sticker_image|self_image)|memory_(?:append|query|clear|remove)|report_feedback|collect_sticker|sticker_note))$/.test(r.tool)?r.tool:'其他工具',
        status:['完成','失败','跳过','待合并'].includes(r.status)?r.status:'未知',
        code:executionCode(r.code)}
}
function read(dir:string,id:string){
    try{return readFileSync(path(dir,id),'utf8').trim().split('\n').map(line=>summary(JSON.parse(line)))}catch{return []}
}
export function inspectExecution(dir:string,id:string,limit=5){
    if(!Number.isInteger(limit)||limit<1||limit>10) throw Error('INVALID_LIMIT')
    return read(dir,id).slice(-limit)
}
export function archiveExecution(dir:string,id:string,row:Row){
    if(row.tool==='diary_write'||row.tool==='private_diary') return
    try{
        mkdirSync(join(dir,'logs','executions'),{recursive:true})
        const file=path(dir,id)
        const lines=[...read(dir,id).slice(-399),summary(row)].map(r=>JSON.stringify(r)+'\n')
        while(Buffer.byteLength(lines.join(''))>65536) lines.shift()
        writeFileSync(file+'.tmp',lines.join(''))
        renameSync(file+'.tmp',file)
    }catch{/* Diagnostics must not interrupt delivery. */}
}
