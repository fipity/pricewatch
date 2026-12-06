// Sale-week checking (Round 7, phase 32): during the big sales, listings at the
// stores having one are checked more often. Windows are from docs/PLAN.md
// "Phase 31 findings": the day before the widest start a store published, to
// the widest end. Dates are local (TIMEZONE). The user chose every 2 hours,
// for Boxing Day, Black Friday, EOFY and Prime Day (Amazon only).
import type { DatabaseSync } from 'node:sqlite';
import type { Config } from './config.ts';
import { blackFriday, EVENTS } from './seasons.ts';
import { localDate, partsIn } from './backups.ts';

const DAY = 86_400_000;
const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export interface SaleWindow { id: string; name: string; year: number; start: string; end: string }
export interface SaleDef {
  id: string; name: string;
  /** The window for the sale of this year (Boxing Day: starting in December of it). */
  window: (y: number) => { start: string; end: string };
  /** Only listings at these stores (Prime Day: Amazon). */
  domains?: string[];
}

export const SALES: SaleDef[] = [
  // Myer and Amazon online from the 24th (Target "a few days before"); Appliances Online to 4 Jan.
  { id: 'boxing-day', name: 'Boxing Day sales', window: (y) => ({ start: iso(y, 12, 23), end: iso(y + 1, 1, 4) }) },
  // Officeworks from the Monday 11 days before (16 Nov 2026), Amazon the Tuesday; to Officeworks' 2 Dec.
  { id: 'black-friday', name: 'Black Friday sales', window: (y) => { const bf = blackFriday(y); return { start: addDays(bf, -12), end: addDays(bf, 5) }; } },
  { id: 'eofy', name: 'EOFY sales', window: (y) => ({ start: iso(y, 5, 31), end: iso(y, 6, 30) }) },
  { id: 'prime-day', name: 'Prime Day', domains: ['amazon.com.au'],
    window: (y) => { const w = EVENTS.find((e) => e.id === 'prime-day')!.window(y); return { start: addDays(w.start, -1), end: w.end }; } },
];

/** A store's own published dates, where wider than the general window. */
const STORE_DATES: Record<string, Record<string, Record<number, { start?: string; end?: string }>>> = {
  'myer.com.au': { 'boxing-day': { 2026: { end: '2027-01-10' } } }, // myer.com.au/content/boxing-day-sale, read 2026-12-06
};

const bare = (domain: string) => domain.replace(/^www\./, '');

export function windowFor(s: SaleDef, y: number, domain?: string): SaleWindow {
  const w = s.window(y);
  const own = domain ? STORE_DATES[bare(domain)]?.[s.id]?.[y] : undefined;
  return { id: s.id, name: s.name, year: y, start: own?.start && own.start < w.start ? own.start : w.start, end: own?.end && own.end > w.end ? own.end : w.end };
}

type SalesCfg = Pick<Config, 'SALES' | 'TIMEZONE'>;

/** The sales on at this store today (local date), widest store dates included. None with SALES=off. */
export function salesOn(domain: string, now: Date, cfg: SalesCfg): SaleWindow[] {
  if (cfg.SALES === 'off') return [];
  const tz = cfg.TIMEZONE;
  const today = localDate(partsIn(now, tz));
  const y = Number(today.slice(0, 4));
  const out: SaleWindow[] = [];
  for (const s of SALES) {
    if (s.domains && !s.domains.includes(bare(domain))) continue;
    for (const year of [y - 1, y]) { // Boxing Day runs into January
      const w = windowFor(s, year, domain);
      if (w.start <= today && today <= w.end) out.push(w);
    }
  }
  return out;
}

/** Every sale on today at any of these stores, with the stores and the last day (for the dashboard note). */
export function salesNow(domains: string[], now: Date, cfg: SalesCfg): (SaleWindow & { domains: string[] })[] {
  const by = new Map<string, SaleWindow & { domains: string[] }>();
  for (const d of new Set(domains)) for (const w of salesOn(d, now, cfg)) {
    const k = `${w.id}:${w.year}`;
    const cur = by.get(k);
    if (!cur) by.set(k, { ...w, domains: [d] });
    else { cur.domains.push(d); if (w.end > cur.end) cur.end = w.end; if (w.start < cur.start) cur.start = w.start; }
  }
  return [...by.values()].sort((a, b) => a.start.localeCompare(b.start));
}

/** The next sale to start after today (any store), for the dashboard's "next" line. */
export function nextSale(now: Date, tz: string): SaleWindow {
  const today = localDate(partsIn(now, tz));
  const y = Number(today.slice(0, 4));
  return SALES.filter((s) => !s.domains).flatMap((s) => [windowFor(s, y), windowFor(s, y + 1)])
    .filter((w) => w.start > today).sort((a, b) => a.start.localeCompare(b.start))[0]!;
}

// ---------- the setting ----------

export interface SaleChecking { enabled: boolean; hours: number }
const DEFAULT: SaleChecking = { enabled: true, hours: 2 };

export function getSaleChecking(db: DatabaseSync): SaleChecking {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'sale_checking'").get() as { value: string } | undefined;
  if (!row) return DEFAULT;
  try { return { ...DEFAULT, ...(JSON.parse(row.value) as Partial<SaleChecking>) }; } catch { return DEFAULT; }
}

export function setSaleChecking(db: DatabaseSync, v: SaleChecking): SaleChecking {
  db.prepare("INSERT INTO settings (key, value) VALUES ('sale_checking', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(v));
  return v;
}

/** Hours between checks of a listing at this store now: the sale rate during a sale, else the usual. */
export function intervalHours(db: DatabaseSync, domain: string, cfg: SalesCfg & Pick<Config, 'CHECK_INTERVAL_HOURS'>, now: Date): number {
  const usual = cfg.CHECK_INTERVAL_HOURS;
  if (cfg.SALES === 'off') return usual;
  const s = getSaleChecking(db);
  return s.enabled && s.hours < usual && salesOn(domain, now, cfg).length ? s.hours : usual;
}
