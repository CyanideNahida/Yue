import assert from 'node:assert/strict'
import {test} from 'node:test'
import {cpSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {opts,temp} from './helpers.js'
import {importLegacy} from '../src/import/run.js'
import {openDatabase} from '../src/db/open.js'
import {one} from '../src/domain/types.js'

test('synthetic audit volumes and all sender variants',async t=>{
    const dir=temp(t), options=opts(dir)
    const sourceRoot=join(dir,'全量 合成')
    cpSync(options.sourceRoot,sourceRoot,{recursive:true})
    const memory=join(sourceRoot,'state/memory')
    const candidate=readFileSync(join(memory,'candidates.jsonl'),'utf8').slice(1).split('\r')[0]!
    writeFileSync(join(memory,'candidates.jsonl'),Array(410).fill(candidate).join('\n'))
    const lines=Array.from({length:5089},(_,i)=>{
        const from=i<2768?'me':i<4988?'user':i<5039?'self':'owner'
        const msgId=i<2768?'':String(i%549)
        const ts=1788000000000+i
        return JSON.stringify({key:['dm',msgId,from,ts].join('|'),conv:'dm',from,msgId,ts,text:'合成对话',media:[]})
    })
    writeFileSync(join(memory,'archive/2026-08.jsonl'),lines.join('\r\n'))
    const notes=Object.fromEntries(Array.from({length:370},(_,i)=>[
        (i<24?'local/':i<48?'meme/':'nk/')+i,{localNote:'备注',tags:['笑'],usage:i<346?'问候':'',lastUsedAt:i<125?1788000000000:0,useCount:1}
    ]))
    writeFileSync(join(sourceRoot,'state/sticker-local-notes.json'),JSON.stringify(notes))
    const report=await importLegacy({...options,sourceRoot})
    assert.ok(report.semantic_pass)
    assert.equal(report.unknownSenderRoles,101)
    const db=openDatabase(options.databasePath,{readonly:true})
    try{
        assert.equal(one(db,'select count(*) n from messages').n,5089)
        assert.equal(one(db,'select count(*) n from messages where external_id is null').n,2768)
        assert.equal(one(db,'select count(*) n from candidates where kind is null').n,410)
        assert.equal(one(db,"select count(*) n from source_records where kind='notes'").n,370)
    }finally{db.close()}
})
