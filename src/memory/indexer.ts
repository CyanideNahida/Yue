import {rebuildEntityGraph} from './entities.js'
import { transaction } from '../db/transaction.js';
import { rows, type YueDatabase } from '../domain/types.js';
import { tokenizerVersion } from './tokenize.js';

import {documentWriter,isSearchEligible} from './search-projection.js'
export {upsertSearchDocument as indexLive} from './search-projection.js'

export function rebuildSearchIndex(db: YueDatabase) {
    return transaction(db, () => {
        db.exec('DELETE FROM search_docs')
        const sql = (['card','message','episode'] as const).map(isSearchEligible).join(' UNION ALL ')
        const docs = rows(db,sql+' ORDER BY scope,kind,id')
        docs.forEach(documentWriter(db))
        // Legacy upgrades can rebuild text before migration 011 runs.
        if(db.prepare("select 1 from sqlite_master where name='memory_entity_links'").get()) rebuildEntityGraph(db)
        return { documents: docs.length, tokenizerVersion, icu: process.versions.icu };
    });
}

export type IndexReport = ReturnType<typeof rebuildSearchIndex>;
