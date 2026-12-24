import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { relative, isAbsolute, resolve, basename } from 'node:path';
import { hash } from '../domain/identity.js';

export function inside(root: string, path: string) {
    const rel = relative(root, path);
    return !isAbsolute(rel) && !/^\.(\.)([\\/]|$)/.test(rel);
}

export function safePath(root: string, path: string) {
    if (/^[\\/]|(^|[\\/])\.\.([\\/]|$)|:|\0/.test(path))
        throw Error('BLOCKED_PATH');
    let current = root;
    for (const part of path.split(/[\\/]/)) {
        current = resolve(current, part);
        if (!inside(root, current) || (existsSync(current) && (lstatSync(current).isSymbolicLink() || !inside(root, realpathSync(current)))))
            throw Error('BLOCKED_PATH');
    }
    return current;
}

export interface SourceFile {
    path: string;
    kind: string;
    size: number;
    mtime: number;
    sha256: string;
}

export interface SourceManifest {
    root: string;
    files: SourceFile[];
    digest: string;
}

export async function scanLegacySource(root: string): Promise<SourceManifest> {
    root = realpathSync(root);
    const files: SourceFile[] = [];
    const seen = new Set<string>();
    function add(path: string, kind: string) {
        const file = safePath(root, path);
        if (!existsSync(file))
            return;
        const real = realpathSync(file);
        const key = process.platform === 'win32' ? real.toLowerCase() : real;
        if (seen.has(key)) return;
        seen.add(key);
        path = relative(root, file).replaceAll('\\', '/');
        const stat = statSync(file);
        if (!stat.isFile())
            throw Error('INVALID_FILE');
        files.push({ path, kind, size: stat.size, mtime: stat.mtimeMs, sha256: hash(readFileSync(file)) });
    }
    for (const prefix of ['', 'state/', 'memory/', 'state/memory/', 'companion-memory/', 'state/companion-memory/', 'state/companion/', 'state/companion/memory/', 'data/memory/', 'companion/', 'data/companion-memory/']) {
        for (const name of ['cards.json', 'continuity.json', 'candidates.jsonl'])
            add(prefix + name, name.split('.')[0]!);
        const dir = safePath(root, prefix + 'archive');
        if (existsSync(dir))
            for (const name of readdirSync(dir).sort())
                if (/\.jsonl$/i.test(name))
                    add(prefix + 'archive/' + name, 'archive');
    }
    const canon = safePath(root, 'persona/canon.json');
    if (existsSync(canon)) {
        const raw = readFileSync(canon);
        let diary;
        try {
            diary = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))?.diary;
        } catch {
            // The persona importer archives and quarantines malformed canon files.
        }
        const relativePart = (s: unknown) => typeof s === 'string' && s.trim() &&
            !/^[\\/]|(^|[\\/])\.\.([\\/]|$)|:|\0/.test(s);
        if (diary && [diary.dir, diary.ownerFile, diary.selfFile].every(relativePart)
            && /\.md$/i.test(diary.ownerFile) && /\.md$/i.test(diary.selfFile)) {
            // Private classification wins even when two paths normalize to the same file.
            add(diary.dir + '/' + diary.selfFile, 'private_diary');
            const owner = diary.dir + '/' + diary.ownerFile;
            add(owner, basename(owner.replaceAll('\\', '/')).toLowerCase() === 'yue-diary-private.md'
                ? 'private_diary' : 'diary');
        }
    }
    for (const prefix of ['qq-diary/', '', 'diary/', 'diaries/', 'memory/', 'state/', 'state/diary/', 'state/memory/', 'persona/', 'docs/', 'data/', 'state/companion-memory/', 'state/companion/', 'companion-memory/', 'state/diaries/', 'memory/diary/', 'data/diary/']) {
        add(prefix + 'Yue-diary.md', 'diary');
        add(prefix + 'Yue-diary-private.md', 'private_diary');
        add(prefix + 'memory.md', 'legacy_memory');
    }
    add('persona/canon.json', 'canon');
    add('roles/玥.md', 'role');
    add('state/stickers.json', 'stickers');
    add('state/sticker-local-notes.json', 'notes');
    return { root, files, digest: hash(JSON.stringify(files)) };
}
