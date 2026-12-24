import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../db/open.js';
import { probeSqlite } from '../db/probe.js';
import { migrate } from '../db/migrate.js';
import { one } from '../domain/types.js';
import { importLegacy } from '../import/run.js';
import { scanLegacySource } from '../import/manifest.js';
import { verifyImport } from '../import/verify.js';
import { verifyAssets } from '../import/stickers.js';
import { generate, privateQuestions } from '../eval/generate.js';
import { synthetic, fixture, evaluate } from '../eval/runner.js';
import { runHard } from '../eval/hard-cases.js';
import { runScale } from '../eval/scale.js';
import { markdown } from '../eval/benchmark.js';
import { resolveScope } from '../domain/policy.js';
import { inspectContext } from '../context/builder.js';
import { compact } from '../compression/compact.js';
import { runChatTurn } from '../core/chat.js';
import { bootstrapHandoff, runDailyReflection } from '../reflection/daily.js';
import { getUsageSummary } from '../gateway/usage.js';
import { createProvider } from '../gateway/client.js';
import { MockProvider, type Settings } from '../gateway/providers.js';
const args = process.argv.slice(2), [command, action] = args;
const has = (s: string) => args.includes('--' + s);
function opt(s: string, def?: string) {
    const value = has(s) ? args[args.indexOf('--' + s) + 1] : def;
    if (value === undefined || value.startsWith('--'))
        throw Error('MISSING_OPTION');
    return value;
}
import {syncAssets,verifyRules} from '../import/assets.js'
function mediaRoots(){
    return Object.fromEntries(['local','meme','packs','destination'].filter(k=>has('media-'+k)).map(k=>[k,opt('media-'+k)]))
}
async function main() {
    if(command==='import'&&action==='assets'){
        const db=openDatabase(opt('db'))
        try{
            migrate(db)
            return await syncAssets(db,opt('source'),has('live')?opt('live'):undefined,has('incremental'),mediaRoots())
        }finally{db.close()}
    }
    const fallback = has('fallback') || opt('search-mode', 'auto') === 'fallback';
    if (command === 'doctor') {
        mkdirSync('var', { recursive: true });
        const dir = mkdtempSync('var/探针 ');
        const db = openDatabase(join(dir, '玥.db'), { searchMode: fallback ? 'fallback' : 'auto' });
        try {
            migrate(db);
            return { ...probeSqlite(), searchMode: db.searchMode, schemaVersion: one(db, 'pragma user_version').user_version, foreignKeys: one(db, 'pragma foreign_keys').foreign_keys, journalMode: one(db, 'pragma journal_mode').journal_mode, icu: process.versions.icu };
        }
        finally {
            db.close();
            rmSync(dir, { recursive: true });
        }
    }
    if (command === 'import') {
        const r = await importLegacy({ media:mediaRoots(),sourceRoot: opt('source'), databasePath: opt('db', ''), dryRun: has('dry-run'), strict: has('strict'), verifyAssets: has('verify-assets'), timezone: 'Asia/Shanghai', ...(has('asset-root') ? { assetRoot: opt('asset-root') } : {}), ...(has('conv') ? { conversation: opt('conv') } : {}) });
        if (!r.preservation_pass || r.sourceChangedDuringImport || has('strict') && !r.semantic_pass)
            process.exitCode = 1;
        return r;
    }
    const seed = Number(opt('seed', '20261219'));
    if (command === 'eval' && (action === 'hard' || action === 'scale')) {
        if (has('private') || has('db')) throw Error('OFFLINE_ONLY');
        const report = action === 'hard' ? runHard(fallback) : runScale(opt('sizes','1000,10000').split(',').map(Number));
        if (!report.pass) process.exitCode = 1;
        return has('markdown') ? markdown('Yue eval '+action, report) : report;
    }
    if (command === 'eval' && action === 'generate' && (opt('count', '50') !== '50' || !Number.isSafeInteger(seed) || seed < 0))
        throw Error('INVALID_GENERATOR_OPTIONS');
    if (command === 'eval' && !has('private')) {
        if (action === 'generate') {
            writeFileSync(fixture, JSON.stringify(generate(seed), null, 2) + '\n');
            return { seed, count: 50 };
        }
        if (action === 'run') {
            const r = synthetic(fallback);
            if (!r.pass)
                process.exitCode = 1;
            return r;
        }
    }
    if (command && ['inspect-context','chat','usage','compact','reflect'].includes(command)) {
        const db = openDatabase(opt('db'));
        try {
            migrate(db);
            const threadId = opt('thread','desktop'), principalId = opt('principal','owner');
            if (has('mock') && !one(db,'select id from scopes limit 1').id)
                db.exec("insert into scopes values('owner','yue','owner','owner',0);insert into threads values('desktop','owner','desktop',null,0)");
            const {scope,desktop} = resolveScope(db,{threadId,principalId});
            const target = one(db,'select kind from scopes where id=?',scope).kind!=='owner' ? 'qq-group' as const : desktop ? 'desktop' as const : 'qq-reserved2' as const;
            const q = {threadId,principalId,target,asOf:Date.now(),config:{
                keepRecentTurns:Number(opt('keep','16')),softThreshold:Number(opt('soft','120000'))
            }};
            if (command==='inspect-context') return inspectContext(db,q);
            if (command==='usage') return getUsageSummary(db,{scope,since:Number(opt('since','0')),until:Number(opt('until',String(Number.MAX_SAFE_INTEGER)))});
            const providerName=opt('provider','opencode-go');
            if(!has('mock') && (!['opencode-go','deepseek','openai-compatible'].includes(providerName)||!process.env.YUE_API_KEY))
                throw Error('INVALID_PROVIDER_CONFIG');
            const settings:Settings={provider:providerName as Settings['provider'],apiKey:process.env.YUE_API_KEY??'',
                ...(has('base-url')?{baseUrl:opt('base-url')}:{}),...(has('model')?{model:opt('model')}:{}),stream:has('stream')};
            const input={...q,provider:has('mock')?new MockProvider():createProvider(settings),
                ...(!has('mock')&&has('background-model')?{background:createProvider({...settings,model:opt('background-model')})}:{})};
            if(command==='chat') return await runChatTurn(db,{...input,message:opt('message'),autoCompact:has('auto-compact')});
            if(command==='compact') return await compact(db,input);
            if(has('bootstrap')) return await bootstrapHandoff(db,input);
            return await runDailyReflection(db,{...input,force:has('force')});
        } finally {db.close()}
    }
    const path = opt('db');
    const db = openDatabase(path, { readonly: command !== 'assets' || !has('asset-root'), searchMode: fallback ? 'fallback' : 'auto' });
    try {
        if (command === 'verify') {
            const m = await scanLegacySource(opt('source'));
            const r = await verifyImport(db, m);
            if (has('check-idempotency')) {
                const rerun = await importLegacy({ sourceRoot: m.root, databasePath: '', dryRun: true, strict: true, verifyAssets: false, timezone: 'Asia/Shanghai' });
                r.idempotent = r.idempotent && r.logicalHash === rerun.logicalHash;
            }
            if (!r.idempotent) r.semantic_pass = false;
            if (!r.semantic_pass || !r.idempotent)
                process.exitCode = 1;
            return r;
        }
        if (command === 'assets' && action === 'verify')
            return {...verifyAssets(db, has('asset-root') ? opt('asset-root') : undefined),rules:verifyRules(db)};
        if (command === 'eval' && has('private')) {
            const file = opt('out', path + '.private-50.json');
            if (action === 'generate') {
                const qs = privateQuestions(db, seed);
                writeFileSync(file, JSON.stringify(qs), { mode: 384, flag: 'wx' });
                return { count: qs.length };
            }
            if (action === 'run')
                return evaluate(db, JSON.parse(readFileSync(file, 'utf8'))).summary;
        }
        throw Error('UNKNOWN_COMMAND');
    }
    finally {
        db.close();
    }
}
try {
    const output = await main();
    console.log(command==='eval' && (action==='hard'||action==='scale') && typeof output==='string' ? output : JSON.stringify(output));
}
catch (e) {
    console.error(JSON.stringify({ error: e instanceof Error && /^[A-Z_]+$/.test(e.message) ? e.message : 'OPERATION_FAILED' }));
    process.exitCode = 1;
}
