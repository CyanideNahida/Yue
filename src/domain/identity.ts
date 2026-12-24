import { createHash } from 'node:crypto';
export const hash = (x: string | Uint8Array) => createHash('sha256').update(x).digest('hex');
export const stableId = (type: string, ...keys: unknown[]) => hash(JSON.stringify(['qq-bridge', type, keys.length === 1 ? keys[0] : keys]));
