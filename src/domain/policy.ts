import { one, type YueDatabase } from './types.js';

export function resolveScope(db: YueDatabase, q: {
    principalId: string;
    threadId: string;
}) {
    const r = one(db, `SELECT s.id,t.channel FROM threads t JOIN scopes s ON s.id=t.scope
 WHERE t.id=? AND s.principal_id=? AND s.brain_id='yue' AND s.kind IN ('owner','group','public') AND t.channel IN ('desktop','qq')`, q.threadId, q.principalId);
    if (!r.id || !q.principalId || !q.threadId)
        throw Error('ACCESS_DENIED');
    return { scope: String(r.id), desktop: r.channel === 'desktop' };
}
