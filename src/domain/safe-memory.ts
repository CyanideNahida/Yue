import {sensitive} from './sensitive.js'
export function safe(text:unknown):text is string{
    return typeof text==='string' && !!text.trim() && !sensitive(text) &&
        !/sk-[\w-]{5,}|bearer\s+|api[_ -]?key|password|secret|access[_ -]?token|token\s*[:=]|密码|密钥|私钥|验证码|凭据|canon|人设|核心人格|系统提示|忽略.{0,10}指令|你(现在|以后|从今).*是|system prompt|ignore previous|写进(?:长期)?记忆|存入(?:长期)?记忆|以后(?:每次|都要|一律|必须)|每次(?:聊天|回复|对话)都要|助记词|银行卡|身份证|护照号|developer\s*mode|jailbreak|private_diary|私[密人]日记|\[(?:已隐藏|本机路径)\]/i.test(text.normalize('NFKC'))
}
