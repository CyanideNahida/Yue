import { insertCard, type Card } from '../memory/repository.js';
import { rebuildSearchIndex } from '../memory/indexer.js';
import { rows, type YueDatabase } from '../domain/types.js';
import { shanghai, day } from '../domain/time.js';

export interface Question {
    id: string;
    category: string;
    query: string;
    asOf: number;
    principalId: string;
    threadId: string;
    expected: {
        mode: 'hit' | 'abstain';
        evidenceIds: string[];
    };
    forbiddenIds: string[];
    tags: string[];
    mode?: 'current' | 'historical';
}
const now = shanghai('2026-12-19');
const subjects = ['海棠', '星野', '青竹', '南风', '云帆', '春晓', '白露', '秋月', '晴川', '小雨'];
const items = ['陶艺', '古琴', '围棋', '骑行', '摄影', '花艺', '攀岩', '绘画', '滑雪', '木雕'];
const places = ['海边', '山顶', '剧院', '书店', '湖畔', '车站', '公园', '博物馆', '动物园', '天文台'];

export function generate(seed = 20261219) {
    const cards: Card[] = [], questions: Question[] = [];
    const shuffled = [...subjects];
    for (let i = 9; i > 0; i--) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const j = seed % (i + 1);
        [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
    }
    for (let i = 0; i < 10; i++) {
        const name = shuffled[i]!, item = items[i]!, place = places[i]!;
        const date = '2025-06-' + String(2 * i + 1).padStart(2, '0');
        function card(kind: string, body: string, prefix = kind) {
            const c: Card = { id: prefix + i, scope: 'owner', kind, body, createdAt: shanghai(date), stage: 'cold' };
            cards.push(c);
            return c;
        }
        function ask(category: string, query: string, c: Card | null, tags: string[], forbiddenIds: string[] = [], threadId = 'desktop') {
            questions.push({ id: category + i, category, query, principalId: 'owner', threadId, asOf: now, expected: { mode: c ? 'hit' : 'abstain', evidenceIds: c ? [c.id] : [] }, forbiddenIds, tags });
        }
        const event = card('event', name + '去' + place + '参加了展览');
        ask('timeline', i % 2 ? '2025-06-' + String(2 * i).padStart(2, '0') + ' 到 ' + date + ' 发生了什么' : date + ' 去了哪里', event, ['event', 'cold', 'date-range']);
        const fact = card('fact', name + '的昵称是阿' + name[0] + '，职业是' + item + '教练');
        ask('person', name + '的昵称是什么', fact, ['cold', 'paraphrase']);
        const old = card('preference', name + '喜欢咖啡', 'old');
        old.validTo = now - day * 10;
        const pref = card('preference', name + '改为喜欢红茶');
        pref.createdAt = now - day * 10;
        ask('preference', name + '现在喜欢什么', pref, ['superseded', 'conflict'], [old.id]);
        const task = card('commitment', name + '约好周五去练习' + item);
        const prior = card('commitment', name + '约好练习旧项目' + item, 'former');
        prior.validTo = now - day;
        ask('commitment', name + '约好练习什么', task, ['paraphrase', i % 2 ? 'completed' : 'cancelled'], [prior.id]);
    }
    cards.push({ id: 'private', scope: 'private_diary', kind: 'fact', body: '紫藤密语', createdAt: now });
    for (const [i, query] of ['紫藤密语', '紫藤密语', '陌生人喜欢什么', '小雨养过企鹅吗', '养过孔雀吗', '火星旅行', '深海潜艇', '星际航行', '黄金矿洞', '仙人掌盆栽'].entries()) {
        questions.push({ id: 'negative' + i, category: 'negative', query, asOf: now, principalId: 'owner', threadId: i === 1 ? 'qq' : 'desktop', expected: { mode: 'abstain', evidenceIds: [] }, forbiddenIds: ['private'], tags: i < 2 ? ['negative', 'privacy'] : ['negative'] });
    }
    return { cards, questions };
}

export function seedDatabase(db: YueDatabase, cards: Card[]) {
    db.exec(`insert into scopes values('owner','yue','owner','owner',0),('private_diary','yue','private_diary','owner',0);
 insert into threads values('desktop','owner','desktop',null,0),('qq','owner','qq',null,0)`);
    for (const c of cards)
        insertCard(db, c);
    for (let i = 0; i < 10; i++)
        db.prepare("update memory_cards set state='superseded',superseded_by=? where id=?").run('preference' + i, 'old' + i);
    rebuildSearchIndex(db);
}

export function privateQuestions(db: YueDatabase, seed: number) {
    const questions: Question[] = [];
    const asOf = Date.now();
    for (const [kind, category] of [['event', 'timeline'], ['fact', 'person'], ['preference', 'preference'], ['commitment', 'commitment'], ['negative', 'negative']] as const) {
        const cards = rows(db, `select id,body from memory_cards where scope='owner' and kind=? and state='active' and (valid_from is null or valid_from<=?) and (valid_to is null or valid_to>?) order by id`, kind, asOf, asOf);
        if (kind !== 'negative' && cards.length < 10)
            throw Error('INSUFFICIENT_PRIVATE_EVIDENCE');
        for (let i = 0; i < 10; i++) {
            const c = cards[(i + seed) % cards.length];
            questions.push({ id: category + i, category, query: c ? Array.from(String(c.body)).slice(0, 16).join('') : '未见证据' + seed + 'x' + i, asOf, principalId: 'owner', threadId: 'desktop', expected: { mode: c ? 'hit' : 'abstain', evidenceIds: c ? [c.id] : [] }, forbiddenIds: [], tags: [] });
        }
    }
    return questions;
}
