import type { Question } from './generate.js';
import type { MemoryHit } from '../domain/types.js';

export function metrics(qs: Question[], answers: MemoryHit[][]) {
    let hit = 0, positive = 0, falsePositive = 0, mrr = 0, privacy = 0, expired = 0;
    const subsets: Record<string, {
        hit: number;
        total: number;
    }> = {};
    qs.forEach((q, i) => {
        const hits = answers[i]!;
        const rank = hits.findIndex(h => h.evidenceIds.some(id => q.expected.evidenceIds.includes(id))) + 1;
        if (hits.some(h => h.evidenceIds.some(id => q.forbiddenIds.includes(id)))) {
            if (q.tags.includes('privacy'))
                privacy++;
            else
                expired++;
        }
        if (q.expected.mode === 'abstain') {
            if (hits.length)
                falsePositive++;
            return;
        }
        positive++;
        const ok = Number(rank > 0 && rank <= 3);
        hit += ok;
        if (rank)
            mrr += 1 / rank;
        for (const key of [q.category, ...q.tags.filter(t => t === 'cold' || t === 'event')]) {
            const s = subsets[key] ??= { hit: 0, total: 0 };
            s.hit += ok;
            s.total++;
        }
    });
    return { hitAt3: hit, positive, negative: qs.length - positive, falsePositive, falsePositiveRate: falsePositive / (qs.length - positive), mrr: +(mrr / positive).toFixed(4), privacy, expired, subsets };
}
