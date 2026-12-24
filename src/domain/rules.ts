import {one,type YueDatabase} from './types.js'

export function ruleView(text:string,model?:string){
    const safe=text.replace(/"diary"\s*:\s*\{[^{}]*\}/g,block=>{
        try{return '"diary":'+JSON.stringify(JSON.parse(block.slice(block.indexOf('{')),(k,v)=>['dir','ownerFile','selfFile'].includes(k)?undefined:v))}
        catch{return block}
    }).replace(/(?:diary\.(?:dir|ownerFile|selfFile)|ownerFile|selfFile)\s*[:=：]\s*["']?[^\s"'，。]+["']?/gi,'[路径已隐藏]')
        .replace(/qq-diary|Yue-diary(?:-private)?\.md/gi,'[路径已隐藏]')
    return model===undefined?safe:safe.replaceAll('{{model}}',()=>model)
}
export function forbiddenPhrases(db:YueDatabase):string[]{
    const row=one(db,"select body from verbatim_assets a join asset_manifests m on a.sha=json_extract(m.entries,'$.canon') join kv k on m.digest=json_extract(k.value_json,'$') where a.kind='canon' and k.scope='owner' and k.key='assets.current'")
    const raw=row.body??one(db,"select body from persona_assets where scope='owner' and kind='canon' order by rowid desc limit 1").body
    return JSON.parse(String(raw??'{}').replace(/^\uFEFF/,'')).forbiddenPhrases??[]
}
export function forbidden(text:string,phrases:string[]){
    return /[认记挡守]/.test(text)||phrases.some(f=>f&&text.includes(f))
}
