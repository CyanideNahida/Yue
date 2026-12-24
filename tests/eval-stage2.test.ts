import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runHard } from '../src/eval/hard-cases.js'
import { runScale } from '../src/eval/scale.js'

for(const mode of ['fts5','fallback']){
    test('Stage 2 adversarial memory gates — '+mode,()=>{
        const r=runHard(mode==='fallback')
        assert.equal(r.searchMode,mode)
        assert.deepEqual([r.totalCases,r.activeCases,r.diagnosticCases],[140,100,40])
        assert.deepEqual(Object.values(r.dimensions).map(d=>d.total),[25,20,20,15,20,20,20])
        assert.deepEqual([r.privacyLeaks,r.crossScopeLeaks,r.futureLeaks,r.expiredLeaks,r.drift],[0,0,0,0,0])
        const d=r.dimensions.l2_detail_drilldown
        assert.equal(d.summaryOnlyHit,0)
        assert.ok(d.drilldownHit>=23 && d.drilldownHit===d.hit)
        assert.ok(r.dimensions.revision_chain.rate>=.9 && r.dimensions.temporal_timeline.rate>=.9)
        assert.ok(r.falsePositiveRate<=.05)
        assert.equal(r.pass,true)
    })
}

test('Stage 2 FTS5 scale, chatter and frozen prefix',()=>{
    const r=runScale()
    assert.deepEqual(r.scales.map(s=>s.size),[1000,10000])
    for(const s of r.scales){
        assert.ok(s.documents===2.1*s.size && s.dbBytes>0 && s.queriesPerApi>=40)
        for(const p of [s.recall,s.catalogSearch,s.expandMemory,s.browseTimeline]){
            assert.ok(p.p50ms>0 && p.p50ms<=p.p95ms && p.p95ms<=p.p99ms)
        }
        assert.ok(s.recall.p95ms<50 && s.expandMemory.p95ms<50,JSON.stringify(s))
    }
    assert.deepEqual([r.noise.days,r.noise.chatter,r.noise.total],[365,3000,20])
    assert.equal(r.noise.coreHitAt3,r.noise.hit/20)
    assert.deepEqual([r.turns,r.prefixDriftCount,r.prefixStabilityRate],[100,0,1])
    assert.ok(r.distinctHits>1 && r.timeLabels>1)
    assert.equal(r.pass,true)
})

test('Stage 2 rejects unsupported or duplicate scales before seeding',()=>{
    for(const sizes of [[],[0],[1000,1000],[50001]]) assert.throws(()=>runScale(sizes),/INVALID_SIZES/)
})
