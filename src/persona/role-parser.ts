export interface RoleSection {
    heading: string;
    mode: 'all' | 'v1' | 'v2';
    ordinal: number;
    body: string;
    warning?: string;
}
const marker = /[〔【\[（(「〈《{]\s*(一代|二代|[12]代|第[一二12]代|v[12]|reserved2?|[12])\s*[〕】\]）)」〉》}]/i;

export function parseRoleSections(raw: string): RoleSection[] {
    const result: RoleSection[] = [];
    let parent = 0;
    for (const line of raw.split(/(?<=\n)/)) {
        if (!line)
            continue;
        const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
        if (!heading && result.length) {
            (result.at(-1)!).body += line;
            continue;
        }
        const title = heading?.[2] ?? '';
        const tag = marker.exec(title.normalize('NFKC'))?.[1];
        const mode = tag ? /[二2]/.test(tag) ? 'v2' : 'v1' : 'all';
        const depth = heading?.[1]?.length ??
            0;
        const section: RoleSection = { heading: title, mode, ordinal: result.length, body: line };
        if (!tag && parent && depth > parent)
            section.warning = 'MODE_RESET';
        if (tag || depth <= parent)
            parent = tag ? depth :
                0;
        result.push(section);
    }
    return result;
}
