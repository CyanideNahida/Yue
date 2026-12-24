import {image} from './media.js'
import { Reader, required } from './reader.js';


import { rows, type Row, type YueDatabase } from '../domain/types.js';
import { timestamp } from '../domain/time.js';
function date(x: unknown) {
    return x == null ? null : timestamp(typeof x === 'string' ? Date.parse(x) : x);
}
function cleanUrl(s: string) {
    try {
        const u = new URL(s);
        return /^https?:$/.test(u.protocol) ? u.origin + u.pathname : null;
    }
    catch {
        return null;
    }
}

export function stickers(r: Reader, x: Row, root: string) {
    const notes = r.file.kind === 'notes';
    if (!x || typeof x !== 'object' || notes === Array.isArray(x))
        throw Error('INVALID_STICKERS');
    for (const [key, v] of Object.entries(x)) {
        r.record('/' + key.replaceAll('~', '~0').replaceAll('/', '~1'), v, (record, link) => {
            const id = required(notes ? key : v.id ?? v.emoji_id);
            const localId = notes && /^(local|meme|nk)[/\\].+\.(gif|png|jpe?g|webp)$/i.test(id);
            let path = v.localPath ?? (localId ? id : null), availability = 'unverified';
            if (path)
                try {
                    if (/^[\\/]|:|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path))
                        throw Error();
                    if (!/\.(gif|png|jpe?g|webp)$/i.test(path))
                        throw Error();
                }
                catch {
                    path = null;
                    availability = 'blocked';
                }
            if (notes)
                r.db.prepare("insert or ignore into stickers(id,scope,source,availability,root_key,relative_path) values(?,'owner','local',?,?,?)").run(id, availability, path ? 'local' : null, path);
            else
                r.db.prepare(`insert into stickers(id,scope,source,resource_id,remote_url,md5,description,root_key,relative_path,animated,byte_size,availability,created_at,updated_at)
 values(?,'owner',?,?,?,?,?,?,?,?,?,?,?,?) on conflict(id) do update set relative_path=excluded.relative_path,remote_url=excluded.remote_url,description=excluded.description,availability=excluded.availability where stickers.scope='owner'`).run(id, v.source ?? 'legacy', v.resId ?? v.emoji_id ?? null, cleanUrl(v.url), v.md5 ?? null, v.desc ?? null, path ? 'local' : null, path, v.animated == null ? null : +!!v.animated, v.bytes ?? null, availability, date(v.createdAt), date(v.updatedAt));
            link('stickers', id);
            const used = v.lastUsedAt;
            const invalid = used != null && used !== 0 && (!Number.isSafeInteger(used) || used < 1000000000000 || used >= 10000000000000);
            r.db.prepare(`insert into sticker_notes values(?,?,?,?,?,?,?,?) ON CONFLICT(sticker_id) DO UPDATE SET
 local_note=excluded.local_note,usage_hint=excluded.usage_hint,tags_json=excluded.tags_json,use_count=max(use_count,excluded.use_count),last_used_at=nullif(max(coalesce(last_used_at,0),coalesce(excluded.last_used_at,0)),0),source_record_id=excluded.source_record_id`).run(id, v.localNote ?? '', v.usage ?? '', JSON.stringify(v.tags ?? []), v.useCount ?? 0, invalid || !used ? null : used, v.lastContext ?? null, record);
            link('sticker_notes', id);
            if (invalid)
                return 'INVALID_LAST_USED';
        });
    }
}

export function verifyAssets(db: YueDatabase, root?: string) {
    const result = { available: 0, missing: 0, blocked: 0, unverified: 0 };
    for (const s of rows(db, 'select * from stickers')) {
        let state: keyof typeof result = s.availability, digest = s.file_hash;
        if (root && s.relative_path && s.source!=='yue-collection') {
            digest = null;
            try {
                digest=image(root,s.relative_path).sha
                state='available'
            }catch(e){
                state=(e as NodeJS.ErrnoException).code==='ENOENT'?'missing':'blocked'
            }
            db.prepare('update stickers set availability=?,file_hash=? where id=?').run(state, digest, s.id);
        }
        result[state]++;
    }
    return result;
}
