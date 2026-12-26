import test from 'node:test'
import assert from 'node:assert/strict'
import {memory,q,temp} from './helpers.js'
import {shanghai} from '../src/domain/time.js'
import {formatHandoff,parseHandoff,normalizeHandoff,rolloverHandoff} from '../src/memory/handoff.js'
import {active,buildContext,publish} from '../src/context/builder.js'
import {compact} from '../src/compression/compact.js'
import {bootstrapHandoff,runDailyReflection,scheduledSummary} from '../src/reflection/daily.js'
import {runChatTurn} from '../src/core/chat.js'
import {addEpisode,executeTool} from '../src/core/tools.js'
import {MockProvider} from '../src/gateway/providers.js'
import {insertCard} from '../src/memory/repository.js'

const night=shanghai('2026-12-25','23:20')
const evening=night-60000
const input={...q(''),target:'desktop' as const,asOf:evening,message:'一起喝茶'}
const slots={longTerm:'他偏爱桂花茶',afterglow:'我和他一起看雪',commitments:'2026-12-25 私人影院看片 / 过圣诞\n2026-12-26 一起散步'}

test('structured roundtrip, legacy migration, plain and empty input',()=>{
    assert.deepEqual(parseHandoff(formatHandoff(slots)),slots)
    const old='近况：我和他一起看雪 未完成约定：周五圣诞夜私人影院一起看片；明早叫起床'
    const parsed=parseHandoff(old)
    assert.equal(parsed.afterglow,slots.afterglow)
    assert.equal(parsed.commitments,'周五圣诞夜私人影院一起看片\n明早叫起床')
    const migrated=normalizeHandoff(old,shanghai('2026-12-24'))
    assert.match(migrated,/【待续约定】\n2026-12-25圣诞夜私人影院一起看片\n2026-12-25 早上叫起床/)
    assert.doesNotMatch(migrated,/[认记挡守]/)
    assert.equal(parseHandoff('我答应明早叫他起床').commitments,'我答应明早叫他起床')
    for(const raw of ['','新的交接','handoff','一行\n二行']) assert.equal(normalizeHandoff(raw,night),raw)
})

test('Beijing anchoring, duplicate, safety and slot limits',()=>{
    const asOf=Date.parse('2026-12-24T16:01:00Z')
    const result=normalizeHandoff({默契:'明天也喝茶',余温:'今晚一起看雪\n今晚一起看雪',约定:['明早叫醒','明晚散步','下周五看展','后天买花']},asOf)
    assert.deepEqual(parseHandoff(result),{longTerm:'明天也喝茶',afterglow:'2026-12-25 晚上一起看雪',
        commitments:'2026-12-26 早上叫醒\n2026-12-26 晚上散步\n2027-01-01看展\n2026-12-27买花'})
    assert.equal(normalizeHandoff(result,night),result)
    assert.equal(normalizeHandoff('private_diary',night),'')
    const clean=normalizeHandoff({longTerm:'茶'.repeat(300),afterglow:'认记挡守\n密码\n'+'雪'.repeat(300),commitments:'明天'+'花'.repeat(300)},night)
    assert.doesNotMatch(clean,/[认记挡守]|密码/)
    assert.deepEqual(Object.values(parseHandoff(clean)).map(v=>v.length),[280,280,240])
})

test('only elapsed plans move, future time stays byte stable and newest warmth survives',()=>{
    const raw='  未完成约定：2026-12-25 23:45 看星星；2026-12-25 叫起床；2026-12-25 私人影院看片 / 过圣诞  '
    assert.deepEqual(rolloverHandoff(raw,night-1),{handoff:raw,changed:false})
    const next=rolloverHandoff(raw,night)
    assert.ok(next.changed)
    assert.equal(parseHandoff(next.handoff).commitments,'2026-12-25 23:45 看星星')
    assert.equal(parseHandoff(next.handoff).afterglow,'2026-12-25 私人影院看片 / 过圣诞')
    assert.deepEqual(rolloverHandoff(next.handoff,night),{handoff:next.handoff,changed:false})
    const busy=formatHandoff({...slots,afterglow:'2026-12-20 '+'雪'.repeat(269)})
    const moved=parseHandoff(rolloverHandoff(busy,night).handoff)
    assert.match(moved.afterglow,/2026-12-25 私人影院/)
    assert.equal(moved.commitments,'2026-12-26 一起散步')
    const repeat='【待续约定】2026-12-26 早上 提醒喝水'
    assert.deepEqual(rolloverHandoff(repeat,night,new Set(['2026-12-25 提醒喝水'])),{handoff:repeat,changed:false})
})

for(const chat of [false,true]) test('nightly revision and frozen daytime prefix, chat='+chat,async t=>{
    const db=memory(t),provider=new MockProvider(),opts={...input,provider}
    await runChatTurn(db,{...opts,asOf:shanghai('2026-12-24')})
    if(chat) await runChatTurn(db,opts)
    const base=publish(db,opts,active(db,opts),2,formatHandoff(slots))
    executeTool(db,{...opts,diaryCheck:true},'diary_write',{private:true,body:'隐私段落'})
    await runDailyReflection(db,opts)
    assert.equal(active(db,opts).id,base.id)
    provider.calls.length=0
    for(let i=0;i<2;i++) await runDailyReflection(db,{...opts,asOf:night})
    assert.equal(provider.calls.length,Number(chat))
    const first=buildContext(db,{...opts,asOf:night})
    assert.equal(first.view.revision,base.revision+1)
    assert.equal(first.view.throughSeq,2)
    assert.equal(parseHandoff(first.view.handoff).commitments,'2026-12-26 一起散步')
    assert.doesNotMatch(JSON.stringify([provider.calls,first.prefix]),/隐私段落/)
    for(const hour of ['08:00','13:00','23:19']){
        const daytime={...opts,asOf:shanghai('2026-12-26',hour)}
        await runChatTurn(db,daytime)
        const after=buildContext(db,daytime)
        assert.equal(after.view.prefixHash,first.view.prefixHash)
        assert.deepEqual(after.prefix,first.prefix)
        assert.equal(after.base.id,first.base.id)
    }
})

test('QQ wake does not restore an old global handoff after retiring the last alarm',async t=>{
    const db=memory(t)
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('qq:private:77','owner','qq',null,0)")
    const opts={...input,provider:new MockProvider(),principalId:'owner',threadId:'qq:private:77',target:'qq-reserved2' as const}
    addEpisode(db,'owner',null,'handoff','未完成约定：2026-12-25 叫起床',evening)
    const before=buildContext(db,opts)
    assert.match(before.view.handoff,/叫起床/)
    await runDailyReflection(db,{...opts,asOf:night})
    const after=buildContext(db,{...opts,asOf:night})
    assert.equal(parseHandoff(after.view.handoff).commitments,'')
    assert.doesNotMatch(after.view.handoff+after.tailNote,/叫起床/)
    assert.equal(opts.provider.calls.length,0)
})

test('manual daytime reflection does not suppress the nightly rollover or late alarms',async t=>{
    const db=memory(t)
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('desktop','owner','desktop',null,0)")
    const opts={...input,provider:new MockProvider(),principalId:'owner',threadId:'desktop'}
    await runChatTurn(db,opts)
    const base=publish(db,opts,active(db,opts),0,'未完成约定：2026-12-25 叫起床；2026-12-25 23:45 提醒喝水')
    await runDailyReflection(db,{...opts,force:true})
    assert.equal(active(db,opts).id,base.id)
    const count=opts.provider.calls.length
    await scheduledSummary(db,{...opts,asOf:night})
    assert.equal(active(db,opts).revision,base.revision+1)
    await scheduledSummary(db,{...opts,asOf:shanghai('2026-12-25','23:46')})
    assert.equal(active(db,opts).revision,base.revision+2)
    assert.equal(opts.provider.calls.length,count)
})

test('owner resolved cards retire only matching plans, bootstrap accepts structured output',async t=>{
    const db=memory(t)
    db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('desktop','owner','desktop',null,0)")
    const provider=new MockProvider(()=>({content:JSON.stringify({handoff:{...slots,commitments:'明天 一起散步\n明早 提醒喝水\n明天 买花'}})}))
    const opts={...input,provider,principalId:'owner',threadId:'desktop'}
    await bootstrapHandoff(db,opts)
    for(const [id,body,resolutionState] of [['walk','2026-12-26 一起散步','done'],['tea','提醒喝水','expired']] as const)
        insertCard(db,{scope:'owner',id,body,kind:'commitment',createdAt:evening,resolutionState})
    await runDailyReflection(db,{...opts,asOf:night})
    const result=parseHandoff(buildContext(db,opts).view.handoff)
    assert.match(result.afterglow,/一起散步/)
    assert.equal(result.commitments,'2026-12-26 买花')
})

test('compaction merges labeled review into structured handoff at write time',async t=>{
    const db=memory(t),opts={...input,provider:new MockProvider(),config:{keepRecentTurns:1}}
    await runChatTurn(db,opts)
    await runChatTurn(db,opts)
    const background=new MockProvider(r=>({content:JSON.stringify([
        {facts:[]},{episode:'我喜欢他泡的茶',handoff:{...slots,commitments:'明早叫醒'}},
        {facts:[],additions:['【共同余温】今晚他泡了茶','【待续约定】下周五看展']}
    ][r.step!])}))
    await compact(db,{...opts,background,backupDir:temp(t)})
    const result=parseHandoff(buildContext(db,opts).view.handoff)
    assert.equal(result.commitments,'2026-12-26 早上叫醒\n2027-01-01看展')
    assert.match(result.afterglow,/2026-12-25 晚上他泡了茶/)
    for(const call of background.calls.slice(1)) assert.match(call.messages.at(-1)!.content,/第一人称.*【长期默契】.*【共同余温】.*【待续约定】/)
})
