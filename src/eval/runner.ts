import { readFileSync } from 'node:fs';
import { openDatabase, type YueDatabase } from '../db/open.js';
import { migrate } from '../db/migrate.js';
import { recall } from '../memory/recall.js';
import { buildSnapshot } from '../memory/snapshot.js';
import { metrics } from './metrics.js';
import { seedDatabase, type Question } from './generate.js';

export function evaluate(db: YueDatabase, qs: Question[]) {
    const times: number[] = [];
    const run = () => qs.map(q => {
        const t = performance.now();
        const hits = recall(db, { ...q, mode: q.mode ?? 'current', text: q.query, limit: 10 });
        times.push(performance.now() - t);
        return hits;
    });
    const answers = run(), repeat = run();
    const drift = answers.filter((a, i) => JSON.stringify(a) !== JSON.stringify(repeat[i])).length;
    times.sort((a, b) => a - b);
    const pct = (p: number) => +(times[Math.ceil(times.length * p) - 1]!).toFixed(3);
    const m = metrics(qs, answers);
    const snapshotTokens = buildSnapshot(db, qs[0]!).tokenEstimate;
    const pass = m.positive === 40 && m.negative === 10 && m.hitAt3 >= 36 && m.falsePositive <= 1 && !m.privacy && !m.expired && !drift;
    return { summary: { searchMode: db.searchMode, ...m, drift, snapshotTokens, p50ms: pct(0.5), p95ms: pct(0.95), pass }, answers };
}
export const fixture = 'fixtures/synthetic/synthetic-50.json';

export function synthetic(fallback = false) {
    const { cards, questions } = JSON.parse(readFileSync(fixture, 'utf8'));
    const db = openDatabase(':memory:');
    try {
        migrate(db);
        seedDatabase(db, cards);
        const main = evaluate(db, questions);
        db.searchMode = 'fallback';
        const alt = evaluate(db, questions);
        const ids = (a: {
            id: string;
        }[]) => JSON.stringify(a.map(x => x.id));
        return { ...(fallback ? alt : main).summary, rankDifferences: main.answers.filter((a, i) => ids(a) !== ids(alt.answers[i]!)).length };
    }
    finally {
        db.close();
    }
}
