export const day = 86400000;

export function timestamp(value: unknown) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 8640000000000000)
        throw Error('INVALID_TIME');
    return value;
}

export function shanghai(date: string, time = '00:00') {
    const n = Date.parse(date + 'T' + time + ':00+08:00');
    if (!Number.isFinite(n) || new Date(n + 8 * 3600000).toISOString().slice(0, 16) !== date + 'T' + time)
        throw Error('INVALID_TIME');
    return n;
}
