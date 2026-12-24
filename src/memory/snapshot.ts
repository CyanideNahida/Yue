import { rows, type YueDatabase } from '../domain/types.js';
import { resolveScope } from '../domain/policy.js';
import { factors } from './rank.js';
import { ongoingSQL } from './repository.js';

export interface SnapshotInput {
    principalId: string;
    threadId: string;
    asOf: number;
    limit?: number;
    tokenBudget?: number;
}

export function buildSnapshot(db: YueDatabase, q: SnapshotInput) {
    const { scope } = resolveScope(db, q);
    const cards = rows(db, `SELECT c.*,${ongoingSQL} ongoing FROM memory_cards c WHERE scope=? AND state='active'
 AND created_at<=? AND due_at IS NULL
 AND (kind NOT IN ('event','commitment') OR (resolution_state='open' AND (event_at IS NULL OR event_at<=created_at)))
 AND (valid_from IS NULL OR valid_from<=?) AND (valid_to IS NULL OR valid_to>?) ORDER BY id`, scope, q.asOf, q.asOf, q.asOf);
    const pool = cards.map(c => {
        const f = factors(c, q.asOf);
        return { id: String(c.id), body: String(c.body), kind: String(c.kind), topic: c.topic, pinned: c.pinned, score: 0.32 * f.importance + 0.23 * f.ongoing + 0.18 * f.recency + 0.12 * f.quality + 0.1 * f.frequency };
    });
    const items: typeof pool = [], topics = new Set<string>();
    let tokenEstimate = 0;
    const value = (c: typeof pool[number]) => c.pinned * 2 + c.score + (topics.has(c.topic) ? 0 : 0.05);
    while (pool.length && items.length < (q.limit ?? 20)) {
        pool.sort((a, b) => value(b) - value(a));
        const c = pool.shift()!, size = Array.from(c.body).length + 4;
        if (tokenEstimate + size > (q.tokenBudget ?? 1024))
            continue;
        tokenEstimate += size;
        if (c.topic)
            topics.add(c.topic);
        items.push(c);
    }
    return { items, tokenEstimate };
}

export type MemorySnapshot = ReturnType<typeof buildSnapshot>;
