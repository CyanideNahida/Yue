import { Reader, decode } from './reader.js';
import { hash, stableId } from '../domain/identity.js';
import { parseRoleSections } from '../persona/role-parser.js';
import { compileRole, validateCanon } from '../persona/role-compiler.js';

export function persona(r: Reader) {
    const raw = decode(r.raw), role = r.file.kind === 'role';
    const data = role ? raw : JSON.parse(raw);
    r.record(role ? 'bytes:0:' + r.raw.length : '/', data, (record, link) => {
        if (!role && !validateCanon(data).valid)
            throw Error('INVALID_CANON');
        function save(kind: string, body: string, mode: string | null = null, ordinal: number | null = null) {
            const id = stableId(kind, r.file.path, ordinal);
            r.db.prepare("insert into persona_assets values(?,'owner',?,?,?,?,?,?)").run(id, kind, mode, ordinal, body, hash(body), record);
            link('persona_assets', id);
        }
        save(r.file.kind, raw);
        if (role) {
            for (const s of parseRoleSections(raw))
                save('role_section', s.body, s.mode, s.ordinal);
            const c = compileRole(raw, 'qq-reserved2');
            r.db.prepare("insert into kv values('owner','legacy.roleV2',?,1,0)").run(JSON.stringify({ hash: hash(c.text), filtered: c.filtered, warnings: c.warnings.length }));
            link('kv', 'legacy.roleV2');
        }
    });
}
