import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

export type YueDatabase = DatabaseSync & {
    searchMode: 'fts5' | 'fallback';
};

export type Row = Record<string, any>;

export function rows(db: YueDatabase, sql: string, ...args: SQLInputValue[]): Row[] {
    return db.prepare(sql).all(...args);
}

export function one(db: YueDatabase, sql: string, ...args: SQLInputValue[]): Row {
    return db.prepare(sql).get(...args) ?? {};
}

export interface RecallQuery {
    principalId: string;
    threadId: string;
    text: string;
    asOf: number;
    mode: 'current' | 'historical';
    limit: number;
}

export interface MemoryHit {
    id: string;
    kind: 'card' | 'message' | 'episode';
    score: number;
    evidenceIds: string[];
    validFrom: number | null;
    validTo: number | null;
    historical: boolean;
    reasons: string[];
}
