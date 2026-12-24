import { parseRoleSections } from './role-parser.js';
import type { Row } from '../domain/types.js';

export type RoleTarget = 'desktop' | 'qq-reserved2' | 'qq-group';
export const GEN1_ROLE_LINE_RE = /一代|v1\b|空格.{0,12}(分条|拆分|分隔|分句|分段|气泡)|(?:分条|拆分|气泡).{0,12}空格|reserved\b/i;

export function compileRole(raw: string, target: RoleTarget) {
    const sections = parseRoleSections(raw);
    if (target === 'qq-reserved2') return { text: raw, filtered: 0, warnings: sections.flatMap(s => s.warning ? [s.warning] : []) };
    const lines: string[] = [];
    let filtered = 0;
    for (const s of sections) {
        const example = /回复示例|示例回复|对话示例|回复样例/.test(s.heading);
        const channel = /QQ|工具|潜水|分条|send_message/i;
        const isPrivate = /私聊|私人|日记|主人|独处|亲密|仅本人/;
        if (s.mode === 'v1' || (target === 'qq-group' && isPrivate.test(s.heading)) || (target === 'desktop' && !example && channel.test(s.heading))) {
            filtered++;
            continue;
        }
        for (let line of s.body.split(/\r?\n/)) {
            if (!line)
                continue;
            if ((target === 'desktop' && channel.test(line) && !example) || (target === 'qq-group' && isPrivate.test(line))) {
                filtered++;
                continue;
            }
            if (example) {
                if (/^#/.test(line))
                    line = line.replace(/[（(【\[][^）)】\]]*空格[^）)】\]]*[）)】\]]/g, '').replace(/空格.*$/, '');
                else
                    line = line.replace(/(?<=[^\x00-\x7f]) +(?=[^\x00-\x7f])/g, '\n');
            }
            else if (GEN1_ROLE_LINE_RE.test(line)) {
                filtered++;
                continue;
            }
            lines.push(line);
        }
    }
    return { text: lines.join('\n'), filtered, warnings: sections.flatMap(s => s.warning ? [s.warning] : []) };
}

export type CompiledRole = ReturnType<typeof compileRole>;

export function validateCanon(input: unknown) {
    const c = input as Row;
    const str = (s: unknown) => typeof s === 'string' && s.trim().length > 0;
    const list = (a: unknown) => Array.isArray(a) && a.length > 0 && a.every(str);
    const path = (v: string) => str(v) && !/(^[/\\]|:|(?:^|[/\\])\.\.(?:$|[/\\])|\0)/.test(v);
    const boundaries = c?.boundaries;
    const validBoundaries = list(boundaries) || (Array.isArray(boundaries) && boundaries.length > 0 &&
        boundaries.every(item => str(item?.text) && list(item?.keywords)));
    const valid = validBoundaries && str(c.name) && str(c.shortName) && str(c.owner?.name)
        && [c.aliases, c.identityLines, c.forbiddenPhrases, c.owner.callAs, c.owner.selfCall].every(list)
        && [c.diary?.dir, c.diary?.ownerFile, c.diary?.selfFile].every(path)
        && (!('_comment' in c) || typeof c._comment === 'string');
    return { valid, errors: valid ? [] : ['INVALID_CANON'] };
}

export type CanonValidationResult = ReturnType<typeof validateCanon>;
