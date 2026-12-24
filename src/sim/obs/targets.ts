/**
 * Scrape targets as Prometheus sees them: the running configuration's static targets, each UP or DOWN by
 * its `up` series. Shared by `/api/v1/targets` and the UI's Target health page.
 */
import type { SimState } from '../state';
import { promQuery } from './prometheus';
import { configTargets, isLive, lastScrape, readPromConfig, shows } from './scrape';

export { PROM_CONFIG, readPromConfig } from './scrape';

export interface ScrapeTarget {
  job: string;
  instance: string;
  /** Target labels (static labels + instance + job). */
  labels: Record<string, string>;
  scrapeUrl: string;
  health: 'up' | 'down' | 'unknown';
  lastError: string;
  /** Seconds since the last scrape, undefined if never scraped. */
  lastScrapeAgo?: number;
  intervalSec: number;
}

/** The targets, or the parse error of the configuration file. */
export function scrapeTargets(state: SimState): { targets: ScrapeTarget[]; error?: string } {
  const parsed = configTargets(state, readPromConfig(state) ?? '');
  if (typeof parsed === 'string') return { targets: [], error: `the configuration file could not be parsed: ${parsed}` };
  const now = Math.floor(state.clock / 1000);
  const targets = parsed.map((t): ScrapeTarget => {
    const { job, instance, labels, scrapeUrl, intervalSec: every } = t;
    const base = { job, instance, labels, scrapeUrl, intervalSec: every };
    let up: number | undefined;
    try {
      const v = promQuery(state, `up{job="${job}",instance="${instance}"}`);
      if (v.type === 'vector' && v.v.length) up = v.v[0].value;
    } catch {
      /* unknown */
    }
    if (isLive(state, t)) {
      const last = lastScrape(state, t);
      if (!last || !shows(state, t)) return { ...base, health: 'unknown', lastError: '' };
      const lastScrapeAgo = Math.max(0, Math.round((state.clock - last.at) / 1000));
      return { ...base, health: last.up ? 'up' : 'down', lastError: last.error ?? '', lastScrapeAgo };
    }
    // Prometheus scrapes itself; it is up whenever it can answer at all.
    if (up === undefined && job === 'prometheus' && /^(localhost|127\.0\.0\.1):9090$/.test(instance)) up = 1;
    if (up === undefined) return { ...base, health: 'unknown', lastError: '' };
    const lastScrapeAgo = now % every || every;
    return up > 0 ? { ...base, health: 'up', lastError: '', lastScrapeAgo } : { ...base, health: 'down', lastError: `Get "${scrapeUrl}": dial tcp ${instance}: connect: connection refused`, lastScrapeAgo };
  });
  return { targets };
}
