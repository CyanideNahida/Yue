import type {Tier} from '../memory/retention.js'
import {classifySalience} from '../memory/salience.js'
import {legacyDefaultDueAt,parseDueAt,defaultRemindWindow} from '../memory/prospective.js'
import {rebuildEntityGraph,syncCardEntities} from '../memory/entities.js'
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { one, rows, type YueDatabase } from '../domain/types.js';
import { rebuildSearchIndex } from '../memory/indexer.js';
import {removeSearchDocument} from '../memory/search-projection.js'
import { transaction } from './transaction.js';
const sql = (name: string) => readFileSync(fileURLToPath(new URL('./migrations/' + name + '.sql', import.meta.url)), 'utf8');

export function migrate(db: YueDatabase) {
    transaction(db, () => {
        const version = one(db, 'pragma user_version').user_version;
        if (version > 1)
            throw Error('UNKNOWN_SCHEMA');
        if (!version)
            db.exec(sql('001-core'));
        db.exec(sql('003-verbatim-assets'));
        db.exec(sql('004-media'));
        db.exec(sql('013-v060-vectors'))
        db.exec(`CREATE TABLE IF NOT EXISTS qq_incoming(
            thread_id TEXT NOT NULL, identity TEXT NOT NULL, body TEXT NOT NULL, occurred_at INTEGER NOT NULL,
            PRIMARY KEY(thread_id,identity));
            CREATE INDEX IF NOT EXISTS qq_incoming_time ON qq_incoming(thread_id,occurred_at DESC);
            CREATE INDEX IF NOT EXISTS qq_confirmed_time ON deliveries(thread_id,updated_at DESC)
                WHERE channel='qq' AND state='confirmed' AND action='message'`);
        db.exec("create index if not exists idx_card_previous on memory_cards(superseded_by) where superseded_by is not null");
        // Upgrade existing projections once, including old tool rows and missing live episodes.
        if (!one(db,"select name from sqlite_master where name='idx_active_body_v030'").name) {
            db.exec("create index idx_active_body_v030 on memory_cards(scope,body) where state='active'");
        }
        const legacy=!rows(db,'pragma table_info(memory_cards)').some(r=>r.name==='event_at')
        if (legacy) {
            db.exec(sql('005-v031-memory'));
        }
        db.exec(sql('006-v032-sustainability'));
        db.exec(sql('007-v033-integrity'));
        if(!one(db,"select 1 ok from pragma_table_info('episodes') where name='committed_at'").ok)
            db.exec('alter table episodes add column committed_at integer')
        const [columns,fts]=sql('008-v04x-triggers').split('-- FTS5')
        const upgrade=!one(db,"select 1 ok from pragma_table_info('memory_cards') where name='triggers_json'").ok
        const active=one(db,"select sql from sqlite_master where name='search_docs_ai'").sql
        // Leave a dormant virtual table alone on runtimes without FTS5.
        if(legacy || upgrade || (db.searchMode==='fallback' && active) ||
            (db.searchMode==='fts5' && !active?.includes('trigger_terms'))){
            db.exec('DROP TRIGGER IF EXISTS search_docs_ai; DROP TRIGGER IF EXISTS search_docs_ad; DROP TRIGGER IF EXISTS search_docs_au')
            if(upgrade) db.exec(columns!)
            if(version && (legacy||upgrade)) rebuildSearchIndex(db)
            if(db.searchMode==='fts5') db.exec(fts!)
        }
        if(!one(db,"select 1 ok from pragma_table_info('memory_cards') where name='importance_tier'").ok)
            db.exec(sql('009-v04x-retention'))
        if(!one(db,"select 1 ok from pragma_table_info('memory_cards') where name='due_at'").ok)
            db.exec(sql('010-v04x-prospective'))
        const graphUpgrade=!one(db,"select 1 ok from sqlite_master where name='memory_entity_links'").ok
        if(!one(db,"select 1 ok from pragma_table_info('memory_cards') where name='entity_pending'").ok)
            db.exec('alter table memory_cards add column entity_pending integer not null default 0 check(entity_pending in (0,1))')
        db.exec(sql('011-v04x-entities'))
        const [salienceSql,ttlSql,indexSql]=sql('012-v060-salience').split(/-- TTL|-- Index/)
        const names=new Set(rows(db,'pragma table_info(memory_cards)').map(r=>r.name))
        const addSalience=!names.has('salience'),addTtl=!names.has('ttl_kind')
        if(addSalience) db.exec(salienceSql!)
        if(addTtl) db.exec(ttlSql!)
        if(addSalience||addTtl){
            const update=db.prepare('update memory_cards set salience=?,ttl_kind=? where id=?')
            const cards=db.prepare(`select id,kind,body,pinned,importance,importance_tier,salience from memory_cards
                where scope!='private_diary' and scope in (select id from scopes where kind!='private_diary')`)
            for(const c of cards.iterate()){
                const meta=classifySalience({kind:String(c.kind),body:String(c.body),pinned:!!c.pinned,
                    importance:Number(c.importance),importanceTier:c.importance_tier as Tier,
                    salience:addSalience?undefined:c.salience})
                update.run(meta.salience,meta.ttlKind,c.id!)
            }
        }
        db.exec(indexSql!)
        const now=Date.now()
        const backfill=db.prepare(`insert or ignore into kv
            select id,'migration.v051_fixes','true',1,? from scopes where id='owner' and kind='owner'`).run(now).changes
        if(backfill){
            const update=db.prepare('update memory_cards set due_at=?,remind_window_start=?,remind_window_end=? where id=?')
            for(const card of rows(db,`select id,body,created_at,due_at from memory_cards
                where scope in (select id from scopes where kind in ('owner','public','group'))
                and state='active' and resolution_state='open' and kind in ('commitment','event')
                and due_at>=?`,now-12*3600000)){
                const due=parseDueAt(card.body,card.created_at)
                if(due===undefined) continue
                // Preserve manually scheduled cards that do not match the old 09:00 default.
                const oldDefault=legacyDefaultDueAt(due)
                if(card.due_at!==due&&card.due_at!==oldDefault) continue
                const win=defaultRemindWindow(due,card.created_at,card.body)
                update.run(due,win.remindWindowStart,win.remindWindowEnd,card.id)
            }
        }
        if(db.prepare(`insert or ignore into kv
            select id,'migration.v061_fixes','true',1,? from scopes where id='owner' and kind='owner'`).run(now).changes){
            // Vectors can outlive their search document. Match both independently.
            for(const table of ['search_docs','memory_vectors']){
                db.exec(`delete from ${table} where kind='message' and (scope,target_id) in (
                    select m.scope,m.id from messages m join scopes s on s.id=m.scope
                    where s.kind!='private_diary' and s.id!='private_diary'
                    and m.role='assistant' and m.channel='qq' and m.turn_id is not null)`)
            }
            const retired=rows(db,`update memory_cards set state='retired',updated_at=?
                where state='active' and kind!='persona' and scope!='private_diary'
                and scope in (select id from scopes where kind!='private_diary')
                and (subject_key in ('当前日期','当前时间','今天日期','今天星期')
                    or (topic in ('日期时间','当前日期') and body glob '*周[一二三四五六日天]*'))
                returning scope,id`,now)
            for(const card of retired){
                removeSearchDocument(db,card.scope,'card',card.id)
                syncCardEntities(db,card.scope,card.id,now)
            }
        }
        if(graphUpgrade||backfill) rebuildEntityGraph(db,now)
        db.exec('pragma user_version=1');
    });
}

export function verifyDatabase(db: YueDatabase) {
    return { integrityCheck: one(db, 'pragma integrity_check').integrity_check === 'ok', foreignKeyViolations: rows(db, 'pragma foreign_key_check').length };
}

export type IntegrityReport = ReturnType<typeof verifyDatabase>;
