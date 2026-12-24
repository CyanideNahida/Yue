import { existsSync, mkdirSync, readFileSync, realpathSync, linkSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase, type YueDatabase } from '../db/open.js';
import { transaction } from '../db/transaction.js';
import { migrate } from '../db/migrate.js';
import { hash } from '../domain/identity.js';
import { rebuildSearchIndex } from '../memory/indexer.js';
import { checkCycles } from '../memory/temporal.js';
import { inside, scanLegacySource, safePath, type SourceManifest } from './manifest.js';
import { Reader, decode } from './reader.js';
import { archive } from './archive.js';
import { candidates } from './candidates.js';
import { continuity } from './continuity.js';
import { cards, resolveCards } from './cards.js';
import { diary } from './diary.js';
import { persona } from './persona.js';
import {syncMedia,type MediaRoots} from './media.js'
import { stickers, verifyAssets } from './stickers.js';
import {hasPreset,syncAssets,verifyRules} from './assets.js'
import {one} from '../domain/types.js'
import { verifyImport } from './verify.js';

export interface ImportOptions {
    sourceRoot: string;
    databasePath: string;
    dryRun: boolean;
    strict: boolean;
    verifyAssets: boolean;
    timezone: 'Asia/Shanghai';
    media?:MediaRoots;
    assetRoot?: string;
    conversation?: string;
    ownerQQ?: string;
}
function populate(db: YueDatabase, m: SourceManifest, o: ImportOptions) {
    db.exec(`insert into scopes values('owner','yue','owner','owner',0),('private_diary','yue','private_diary','owner',0);
 insert into threads values('desktop','owner','desktop',null,0);
 create index if not exists idx_link_target on source_links(target_kind,target_id)`);
    db.prepare("insert into import_runs values(?,?,'1',?,null,'running',null)").run(m.digest, m.digest, Date.now());
    const counts = new Map<string, number>();
    // Resolve continuity references after every card file, regardless of source layout.
    for (const f of m.files.toSorted((a,b) => Number(a.kind==='continuity') - Number(b.kind==='continuity'))) {
        const raw = readFileSync(safePath(m.root, f.path));
        if (hash(raw) !== f.sha256)
            throw Error('SOURCE_CHANGED');
        const r = new Reader(db, f, raw, counts);
        db.prepare("insert into source_files values(?,'qq-bridge',?,?,?,'utf-8',?)").run(r.fileId, f.path, f.sha256, f.size, raw);
        db.prepare('insert into import_files values(?,?)').run(m.digest, r.fileId);
        try {
            transaction(db, () => {
                switch (f.kind) {
                    case 'archive':
                        archive(r);
                        break;
                    case 'candidates':
                        candidates(r);
                        break;
                    case 'cards':
                        cards(r, JSON.parse(decode(raw)));
                        break;
                    case 'continuity':
                        continuity(r, JSON.parse(decode(raw)));
                        break;
                    case 'canon':
                    case 'role':
                        persona(r);
                        break;
                    case 'stickers':
                    case 'notes':
                        stickers(r, JSON.parse(decode(raw)), realpathSync(o.assetRoot ?? m.root));
                        break;
                    default: diary(r);
                }
            });
        }
        catch {
            r.record('file', undefined);
        }
    }
    const conv = db.prepare("select external_key from threads where channel='qq' union select conversation_key from candidates").all();
    if (conv.length > 1 || conv.some(c => o.conversation && c.external_key !== o.conversation))
        throw Error('AMBIGUOUS_CONVERSATION');
    resolveCards(db);
    checkCycles(db);
    if (o.verifyAssets)
        verifyAssets(db, o.assetRoot ?? m.root);
    return rebuildSearchIndex(db);
}

export async function importLegacy(o: ImportOptions) {
    const m = await scanLegacySource(o.sourceRoot);
    const target = resolve(o.databasePath || '.');
    let stage = ':memory:';
    if (!o.dryRun) {
        if (!o.databasePath || inside(m.root, target) || (existsSync(target) && inside(m.root, realpathSync(target))))
            throw Error('INVALID_TARGET');
        let parent = dirname(target);
        while (!existsSync(parent)) {
            if (parent === dirname(parent))
                throw Error('INVALID_TARGET');
            parent = dirname(parent);
        }
        if (inside(m.root, realpathSync(parent)))
            throw Error('INVALID_TARGET');
        mkdirSync(dirname(target), { recursive: true });
        stage = target + '.' + randomUUID() + '.tmp';
    }
    const db = openDatabase(stage);
    try {
        migrate(db);
        const index = transaction(db, () => populate(db, m, o));
        const {destination,...roots}=o.media??{}
        const media=syncMedia(db,o.assetRoot??m.root,{...roots,...(!o.dryRun?{destination:destination??resolve(dirname(target),'media/stickers')}:{})})
        const archiveKey=one(db,"select external_key from threads where channel='qq' and scope='owner' limit 1").external_key
        const peer=o.ownerQQ??String(archiveKey??'').split(':')[1]
        let live:string|undefined
        if(hasPreset(m.root)){
            if(peer&&/^\d+$/.test(peer)&&archiveKey==='private:'+peer){
                live='qq:'+archiveKey
                db.prepare("insert or ignore into threads values(?,'owner','qq',?,0)").run(live,live)
            }
            await syncAssets(db,m.root,live,false,{},0,true)
        }
        const ruleSync={...verifyRules(db),predecessorBound:!!live}
        const data=await verifyImport(db,m)
        const dataImport={sourceRecords:data.sourceRecords,mappedRecords:data.mappedRecords,preservation_pass:data.preservation_pass,semantic_pass:data.semantic_pass}
        const report = { media,...data,dataImport,ruleSync,index, published: false };
        if ((await scanLegacySource(m.root)).digest !== m.digest) {
            report.sourceChangedDuringImport = true;
            report.semantic_pass = false;
        }
        const publish = report.preservation_pass && !report.sourceChangedDuringImport && !report.privateIndexLeaks && !report.revived && (report.semantic_pass || (!o.strict && !existsSync(target)));
        db.prepare('update import_runs set finished_at=?,status=?,report_json=?').run(Date.now(), report.semantic_pass ? 'verified' : 'failed', JSON.stringify(report));
        db.close();
        if (!o.dryRun && publish) {
            if (existsSync(target)) {
                const old = openDatabase(target, { readonly: true });
                try {
                    const prior = old.prepare("select manifest_hash from import_runs where importer_version='1'").get();
                    if (!prior)
                        throw Error('NOT_STAGING');
                    if (prior.manifest_hash === m.digest) {
                        const previous = await verifyImport(old, m);
                        report.idempotent = previous.logicalHash === report.logicalHash;
                        if (!report.idempotent)
                            throw Error('STAGING_DIVERGED');
                        report.published = true;
                        return report;
                    }
                    throw Error('USE_NEW_STAGING_PATH');
                }
                finally {
                    old.close();
                }
            }
            // Atomic create without replacing another import published concurrently.
            linkSync(stage, target);
            report.published = true;
        }
        return report;
    }
    finally {
        if (db.isOpen)
            db.close();
        if (!o.dryRun && existsSync(stage))
            unlinkSync(stage);
    }
}

export type ImportReport = Awaited<ReturnType<typeof importLegacy>>;
