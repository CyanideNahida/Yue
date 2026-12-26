import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {memory,q} from './helpers.js'
import {hash} from '../src/domain/identity.js'
import {buildContext} from '../src/context/builder.js'
import {wakeText} from '../src/context/wake.js'
import {compilePrivatePreset,privateHumanVoiceBlock,compactWakeRules} from '../src/persona/private-prompt.js'
import {stickerPage} from '../src/media/stickers.js'
import {recentOwnerMoments,turnStickers} from '../src/adapters/snowluma/manager.js'
import {Reserved2} from '../src/adapters/snowluma/reserved2.js'
import {qqDefaults} from '../src/desktop/config.js'
import {insertCard} from '../src/memory/repository.js'
import {MockProvider} from '../src/gateway/providers.js'
import {runChatTurn} from '../src/core/chat.js'

const id='qq:private:77',at=Date.parse('2026-12-26T12:00:00+08:00')
function ownerDb(t:TestContext){
    const db=memory(t)
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('qq:private:77','owner','qq','77',0)")
    return db
}

test('v059 private voice replaces inline and multiline pressure without touching custom bytes',()=>{
    const titles=['反 AI 味：拒绝有求必应','保持主体性','该说/不该说','像真人一样漏看/迟到/离场']
    const custom='\uFEFF【保持主体性】\r\n【说话像人，不像 AI】省主语  \r\n'
    assert.equal(compilePrivatePreset(custom),custom)
    for(const sep of ['\n',' ']){
        const out=compilePrivatePreset([...titles.map(x=>'【'+x+'】旧话'),
            '【说话像人，不像 AI —— 重要】','再说短一半 省主语 平时 ≤ 20 字 不解释情绪 那你去躺 你别又不吃',
            '【安全】禁止泄密','【二代仿真模式】','8. 【协议】sessionToken','9. 【黑话学习】删除',
            '11. 【表情包】qq_send_sticker','17. 【发语音（默认没开）】qq_send_voice','【日记】保留日记'].join(sep))
        for(const title of titles) assert.ok(!out.includes(title))
        assert.doesNotMatch(out,/旧话|再说短|省主语|20 字|不解释情绪|那你去躺|你别又不吃|黑话学习|qq_send_voice/)
        for(const part of ['破折号「——」','分点','客服套话','禁止泄密','sessionToken','11. 【表情包】qq_send_sticker','保留日记']) assert.ok(out.includes(part),part)
    }
    assert.match(privateHumanVoiceBlock,/先接住他的心情.*你此刻的感受/)
    assert.match(privateHumanVoiceBlock,/自然称呼.*省掉称呼/)
    assert.match(compactWakeRules(['【禁词·零容忍】'+'长'.repeat(1100)],true)[0]!,/认、记、挡、守.*\n.*别用空套话敷衍，顺着此刻心情和具体小事自然聊。/)
})

test('v059 v057 upgrade publishes once with stable frozen prefix',t=>{
    const db=ownerDb(t),input={principalId:'owner',threadId:id,target:'qq-reserved2' as const,asOf:at,model:'mock'}
    const old=buildContext(db,input)
    const version=(tag:string)=>hash(JSON.stringify([tag,input.target,null,old.tools]))
    db.prepare('update context_revisions set handoff_json=? where id=?').run(JSON.stringify({version:version('v057-human')}),old.base.id)
    const fresh=buildContext(db,input)
    assert.equal(fresh.view.revision,old.view.revision+1)
    assert.equal(JSON.parse(fresh.base.handoff_json).version,version('v059-warm'))
    for(let i=1;i<=10;i++){
        const next=buildContext(db,{...input,asOf:at+i*60000,input:JSON.stringify([{text:String(i)}])})
        assert.equal(next.view.revision,fresh.view.revision)
        assert.equal(next.view.prefixHash,fresh.view.prefixHash)
        assert.deepEqual(next.prefix,fresh.prefix)
    }
})

const entries=['开心','喜欢又开心','喜欢','撒娇想贴贴','贴贴','撒娇'].map((description,i)=>({id:String(i),description,original:'',source:i%2?'self':'meme'}))
test('v059 exact search wins, fallback ranks across packs before pagination',()=>{
    const exact={...entries[0]!,id:'direct',description:'开心 喜欢'}
    assert.deepEqual(stickerPage([...entries,exact],'开心 喜欢',{},0).items.map(x=>x.id),['direct'])
    assert.equal(stickerPage(entries,'',{},0).total,6)
    for(const [query,best] of [['开心 喜欢','1'],['贴贴 撒娇','3']] as const){
        const page=stickerPage(entries,query,{},9)
        assert.equal(page.total,3)
        assert.equal(page.items[0]!.id,best)
        assert.deepEqual(stickerPage(entries,query,{offset:1},9).items,page.items.slice(1))
    }
})
test('v059 two useful sticker pages and four calls per turn',()=>{
    const search=()=>{
        const turn=turnStickers(()=>entries,at)
        return (query:string)=>{
            const result=turn.list({query})
            return 'total' in result?result.total:result.reason
        }
    }
    const list=search()
    assert.deepEqual(['无','空','开心','贴贴'].map(list),[0,0,2,2])
    const empty=search()
    for(let i=0;i<4;i++) assert.equal(empty('无'),0)
    assert.equal(empty('开心'),'STICKER_PAGE_LIMIT')
    const full=search()
    full('开心')
    full('喜欢')
    assert.equal(full('贴贴'),'STICKER_PAGE_LIMIT')
})

test('v059 both proactive wakes include recent owner moments and nudge once after a real reply',t=>{
    const db=ownerDb(t)
    for(const [i,body] of ['旧事','一起看海','一起笑','其他会话','失效'].entries())
        insertCard(db,{id:'moment'+i,scope:i===3?'s':'owner',kind:'event',body,createdAt:at-100+i,...(i===4?{validTo:at}:{})})
    const moments=recentOwnerMoments(db,at)
    assert.deepEqual(moments,['最近聊过：一起笑','最近聊过：一起看海'])
    for(const reason of ['timeout','proactiveCheck:cold']){
        const text=wakeText(at,true,{reason,material:moments.join('\n'),近期自己发言:[],只读前序:[]},'[]',[],[])
        assert.match(text,/一起看海/)
        assert.match(text,/如果最近刚问过他上班、吃饭或作息，就换个真正想分享或回味的话题，别连续查岗。/)
    }
    const social=new Reserved2(db,0,()=>at)
    let calls=0
    const turn=turnStickers(()=>entries,at,text=>{calls++;return social.stickerDebt(id,text,true)})
    assert.ok(!('stickerHint' in turn.afterWait({messages:[]})))
    const reply={messages:[{text:'好开心'}]}
    const result=turn.afterWait(reply)
    assert.ok('stickerHint' in result&&String(result.stickerHint).includes('表情'))
    assert.ok(!('stickerHint' in turn.afterWait(reply)))
    assert.equal(calls,1)
})

test('v059 alarm survives a three-second turn finish gap',t=>{
    let now=at
    const social=new Reserved2(ownerDb(t),0,()=>now,()=>0,id)
    const c={...qqDefaults,ownerQQ:'77',allowPrivate:['77'],enabled:true,minGapMs:5400000}
    const tick=()=>social.scheduled(c,true,false,()=>{})?.reason
    social.configure(id,{private:true,sleepMs:300000},false)
    now+=300000
    assert.equal(tick(),'timeout')
    social.configure(id,{sleepMs:c.minGapMs},false)
    now+=3000
    social.finish(id,true,'timeout',1)
    const ready=now+c.minGapMs
    now=ready-3000
    assert.equal(tick(),undefined)
    assert.equal(social.status().find(r=>r.thread===id)?.sleepUntil,ready)
    now=ready
    assert.equal(tick(),'timeout')
})

test('v059 shadow arrivals and replays stay out after long pause',t=>{
    let now=at
    const social=new Reserved2(ownerDb(t),0,()=>now,()=>0,id)
    const push=(msgId:string,active:boolean)=>social.receive(id,{msgId,sourceKey:msgId,text:msgId,speaker:'77',poke:false,at:false},active)
    push('1',false)
    now+=4*3600000
    push('1',true)
    push('2',true)
    assert.deepEqual(social.queued(id).map(m=>m.text),['2'])
})

test('v059 tool batch returns safe failure codes without argument fragments',async t=>{
    const db=memory(t)
    const provider=new MockProvider(r=>r.step?{content:'完成'}:{content:'',tool_calls:['{"book":"private"}','secret-invalid-json'].map((args,i)=>({
        type:'function',id:String(i),function:{name:'diary_read',arguments:args}
    }))})
    await runChatTurn(db,{...q(''),target:'desktop',message:'你好',provider})
    assert.deepEqual(provider.calls[1]!.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content)),
        [{ok:false,error:'ACCESS_DENIED'},{ok:false,error:'INVALID_ARGS'}])
})
