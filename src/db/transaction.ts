import type { YueDatabase } from '../domain/types.js';

export function transaction<T>(db: YueDatabase, fn: () => T): T {
    if (fn.constructor.name === 'AsyncFunction')
        throw Error('ASYNC_TRANSACTION');
    const nested = db.isTransaction;
    db.exec(nested ? 'SAVEPOINT yue_tx' : 'BEGIN IMMEDIATE');
    try {
        const result = fn();
        if (result && typeof (result as any).then === 'function')
            throw Error('ASYNC_TRANSACTION');
        db.exec(nested ? 'RELEASE yue_tx' : 'COMMIT');
        return result;
    }
    catch (e) {
        if (db.isTransaction)
            db.exec(nested ? 'ROLLBACK TO yue_tx; RELEASE yue_tx' : 'ROLLBACK');
        throw e;
    }
}
