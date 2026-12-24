import {wellFormed} from './safe-text.js'

// Match local drives (including spaces), UNC shares and device paths, but
// keep ordinary https:// links and hashes intact. Raw paths never go to QQ.
const paths=/(?:file:\/\/+|(?<![a-z\d])[a-z]:[\\/]|\\\\(?:[?.]\\)?[^\\/\s"'<>|]+[\\/]|(?<![:/])\/\/[^/\s"'<>|]+\/|(?:\/home|\/Users|\/etc|\/var|\/root)\/)[^\r\n"'<>|，。；]*/gi
const credentials=/(?:\bsk-[\w.-]{5,}|\bbearer\s+[\w.+/=-]+|(?:api[_ -]?key|(?:(?:http|ws|access|snowluma)[_ -]?)?token|密码|密钥|口令|私钥|password|passwd|secret|authorization|access[_ -]?key|credential)["']?(?:\s*(?:[:=：]|是|为)\s*["']?(?:bearer\s+)?[^\s，。；、"']+|\s+[a-z\d_\-./]{3,}))/gi
const binary=/(?:data:image\/[\w.+-]+;base64,|base64:\/\/)[a-z\d+/=_-]+/gi

export function redact(value:string,secrets:readonly string[]=[]){
    let clean=wellFormed(value)
    for(const secret of secrets) if(secret) clean=clean.replaceAll(secret,'[已隐藏]')
    return clean.replace(binary,'[图片]').replace(paths,'[本机路径]').replace(credentials,'[已隐藏]')
}
export function sensitive(value:string){
    const norm=value.normalize('NFKC')
    return redact(norm)!==norm
}

export function collectSecrets(c:Pick<import('../desktop/config.js').Config,'apiKey'|'providerProfiles'|'qq'>,handles:Iterable<string>=[]){
    return [...new Set([c.apiKey,c.qq.httpToken,c.qq.wsToken,...Object.values(c.providerProfiles).map(p=>p.apiKey),...handles])]
        .filter(Boolean).sort((a,b)=>b.length-a.length)
}
