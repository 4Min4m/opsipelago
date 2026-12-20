export const DEAD_STATUS: number[];
export const DEAD_CODES: string[];
export function classify(result: number | string | null): 'ok' | 'dead' | 'unverified';
export function byHost(urls: string[]): string[][];
