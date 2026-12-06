// Sale seasons: "usually cheaper in late November (Black Friday)", from one
// listing's own history only. Nothing is claimed until the history can back it:
// a drop at the same time of year in two different years, or a full year
// tracked with one clear low. Most listings say nothing for months; that's
// expected (docs/PLAN.md round 4).
import { formatCents } from '@pricewatch/shared';
import type { HistoryRow } from './repo.ts';
import { partsIn, localDate } from './backups.ts';

const DAY = 86_400_000;
/** A sale: at least this far under the typical price of the 90 days before it. */
export const DIP_PCT = 5;
/** One full year with no repeat yet: the low has to be this clear to mention. */
export const LAST_YEAR_PCT = 10;
/** The weekly summary mentions a season this close to its start. */
export const SOON_DAYS = 21;
const REF_DAYS = 90;
/** At least this much history before a stretch to judge it against. */
const MIN_REF_DAYS = 14;
/** A dip counts as "during" an event this many days either side of it. */
const EVENT_SLACK_DAYS = 3;
/** On sale more than this share of the time: sales aren't seasonal, so nothing is claimed. */
export const MAX_ON_SALE = 0.25;

// ---------- the calendar ----------

export interface Window { start: string; end: string; estimated: boolean }
export interface SaleEvent { id: string; name: string; window: (year: number) => Window }

const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** Black Friday: the fourth Friday of November; Australian sales run that whole week to Cyber Monday. */
export function blackFriday(y: number): string {
  const first = new Date(Date.UTC(y, 10, 1)).getUTCDay(); // 0 Sun … 5 Fri
  return iso(y, 11, 1 + ((5 - first + 7) % 7) + 21);
}

/** Amazon Australia's July Prime Day, as announced (Amazon AU press releases); other years: early to mid July, estimated. */
const PRIME_DAY: Record<number, [string, string]> = {
  2024: ['2024-07-16', '2024-07-21'],
  2025: ['2025-07-08', '2025-07-14'],
  2026: ['2026-07-07', '2026-07-13'],
};

/**
 * The sales a season gets named after. Checked 2026-12-06. Click Frenzy is
 * left out: its operator went into liquidation in March 2026, and its past
 * dates couldn't be confirmed.
 */
export const EVENTS: SaleEvent[] = [
  { id: 'eofy', name: 'EOFY sales', window: (y) => ({ start: iso(y, 6, 1), end: iso(y, 6, 30), estimated: false }) },
  { id: 'prime-day', name: 'Prime Day', window: (y) => (PRIME_DAY[y] ? { start: PRIME_DAY[y]![0], end: PRIME_DAY[y]![1], estimated: false } : { start: iso(y, 7, 7), end: iso(y, 7, 20), estimated: true }) },
  { id: 'black-friday', name: 'Black Friday', window: (y) => { const bf = blackFriday(y); return { start: addDays(bf, -4), end: addDays(bf, 3), estimated: false }; } },
  { id: 'boxing-day', name: 'Boxing Day sales', window: (y) => ({ start: iso(y, 12, 26), end: iso(y + 1, 1, 3), estimated: false }) },
];

// ---------- times of year ----------

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** Half-months, 0 = early January … 23 = late December. */
export const halfMonth = (date: string) => { const [, m, d] = date.split('-').map(Number); return (m! - 1) * 2 + (d! > 15 ? 1 : 0); };
export const halfMonthLabel = (b: number) => `${b % 2 ? 'late' : 'early'} ${MONTHS[Math.floor(b / 2)]}`;
const near = (a: number, b: number) => { const d = Math.abs(a - b) % 24; return Math.min(d, 24 - d) <= 1; };

// ---------- dips ----------

export interface Dip { start: string; end: string; year: number; bucket: number; priceCents: number; refCents: number; pct: number; /** Time on sale, ms. */ ms: number }

interface Seg { from: number; to: number; price: number }

function weightedMedian(segs: Seg[]): number | null {
  const w = segs.map((s) => ({ p: s.price, w: Math.max(s.to - s.from, 1) })).sort((a, b) => a.p - b.p);
  const total = w.reduce((a, x) => a + x.w, 0);
  let acc = 0;
  for (const x of w) { acc += x.w; if (acc >= total / 2) return x.p; }
  return null;
}

/**
 * Sale stretches in a listing's history: buyable prices at least DIP_PCT under
 * the time-weighted typical price of the REF_DAYS before them. Back-to-back
 * stretches merge into one dip (its lowest price and depth).
 */
export function dips(rows: HistoryRow[], tz: string, end = Date.now()): Dip[] {
  const r = rows.filter((x) => x.source === 'server' || x.source === 'browse');
  const segs: Seg[] = [];
  r.forEach((x, i) => {
    if (x.price_cents === null || x.stock === 'out_of_stock') return;
    segs.push({ from: Date.parse(x.observed_at), to: i + 1 < r.length ? Date.parse(r[i + 1]!.observed_at) : end, price: x.price_cents });
  });
  if (!segs.length) return [];
  const first = segs[0]!.from;
  const out: Dip[] = [];
  let cur: Dip | null = null;
  for (const s of segs) {
    const prior = segs.filter((p) => p.to > s.from - REF_DAYS * DAY && p.from < s.from).map((p) => ({ ...p, from: Math.max(p.from, s.from - REF_DAYS * DAY), to: Math.min(p.to, s.from) }));
    const ref = s.from - first >= MIN_REF_DAYS * DAY ? weightedMedian(prior) : null;
    const pct = ref ? ((ref - s.price) / ref) * 100 : 0;
    if (ref && pct >= DIP_PCT) {
      const start = localDate(partsIn(new Date(s.from), tz)), endD = localDate(partsIn(new Date(s.to), tz));
      if (cur && Date.parse(`${cur.end}T00:00:00Z`) >= Date.parse(`${start}T00:00:00Z`) - DAY) {
        cur.end = endD;
        cur.ms += s.to - s.from;
        if (s.price < cur.priceCents) { cur.priceCents = s.price; cur.pct = Math.round(pct * 10) / 10; }
      } else {
        cur = { start, end: endD, year: Number(start.slice(0, 4)), bucket: halfMonth(start), priceCents: s.price, refCents: ref, pct: Math.round(pct * 10) / 10, ms: s.to - s.from };
        out.push(cur);
      }
    } else {
      cur = null;
    }
  }
  return out;
}

// ---------- seasons ----------

export interface Season {
  kind: 'repeat' | 'last_year';
  /** "late November" */
  when: string;
  bucket: number;
  event: { id: string; name: string } | null;
  /** Years it dropped then (repeat), or the one year (last_year). */
  years: number[];
  /** Typical depth of those drops, %. */
  pct: number;
  /** Start of the next such time (the event's window if named), local date, and whether those dates are estimated. */
  next: { start: string; end: string; estimated: boolean };
  /** One line for the popup, dashboard and summary. */
  text: string;
}

/** The event most of these dips fall in (with a few days' slack), if any. */
function eventOf(ds: Dip[]): SaleEvent | null {
  let best: { e: SaleEvent; n: number } | null = null;
  for (const e of EVENTS) {
    const n = ds.filter((d) => [d.year - 1, d.year].some((y) => {
      const w = e.window(y);
      return d.start <= addDays(w.end, EVENT_SLACK_DAYS) && d.end >= addDays(w.start, -EVENT_SLACK_DAYS);
    })).length;
    if (n * 2 >= ds.length && n > 0 && (!best || n > best.n)) best = { e, n };
  }
  return best?.e ?? null;
}

/**
 * The next time to expect it: the named event's dates, else a fortnight from a
 * few days before the day of the year the latest of these sales started
 * (marked estimated: it's only this listing's own past).
 */
function nextWindow(event: SaleEvent | null, latest: Dip, today: string): Season['next'] {
  const y = Number(today.slice(0, 4));
  const md = latest.start.slice(5);
  const own = (yy: number) => { const start = addDays(`${yy}-${md === '02-29' ? '02-28' : md}`, -3); return { start, end: addDays(start, 14), estimated: true }; };
  for (const yy of [y - 1, y, y + 1]) {
    const w = event ? event.window(yy) : own(yy);
    if (w.end >= today) return w;
  }
  return event ? event.window(y + 1) : own(y + 1);
}

const yearsText = (ys: number[]) => (ys.length <= 2 ? ys.join(' and ') : `${ys.slice(0, -1).join(', ')} and ${ys.at(-1)}`);

/**
 * A listing's sale season, or null when its history can't back one.
 * - repeat: dips in the same or a neighbouring half-month in two or more
 *   different years ("Usually cheaper in late November (Black Friday): dropped
 *   then in 2025 and 2026, by about 15%").
 * - last_year: tracked a full year, no repeat yet, and that year's deepest dip
 *   was at least LAST_YEAR_PCT under typical ("Cheapest last year in late
 *   November (Black Friday), about 12% under its usual price").
 */
export function seasonFor(rows: HistoryRow[], tz: string, now = new Date()): Season | null {
  const ds = dips(rows, tz, now.getTime());
  const today = localDate(partsIn(now, tz));
  const reading = rows.filter((x) => x.source === 'server' || x.source === 'browse');
  if (!reading.length) return null;
  const trackedDays = (now.getTime() - Date.parse(reading[0]!.observed_at)) / DAY;
  if (ds.reduce((a, d) => a + d.ms, 0) > MAX_ON_SALE * trackedDays * DAY) return null;

  // Repeat: the half-month with dips in the most different years.
  let best: { b: number; years: Set<number>; ds: Dip[] } | null = null;
  for (let b = 0; b < 24; b++) {
    const hit = ds.filter((d) => near(d.bucket, b));
    // Boxing Day sales run into January: count them as one season by when they started.
    const years = new Set(hit.map((d) => d.year));
    if (years.size >= 2 && (!best || years.size > best.years.size || (years.size === best.years.size && hit.filter((d) => d.bucket === b).length > best.ds.filter((d) => d.bucket === best!.b).length))) best = { b, years, ds: hit };
  }
  if (best) {
    // Name it after the half-month most of its dips started in.
    const counts = new Map<number, number>();
    for (const d of best.ds) counts.set(d.bucket, (counts.get(d.bucket) ?? 0) + 1);
    const b = [...counts].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0]![0];
    const ev = eventOf(best.ds);
    const years = [...best.years].sort();
    const pct = Math.round(best.ds.reduce((a, d) => a + d.pct, 0) / best.ds.length);
    const when = halfMonthLabel(b);
    return {
      kind: 'repeat', when, bucket: b, event: ev ? { id: ev.id, name: ev.name } : null, years, pct,
      next: nextWindow(ev, [...best.ds].sort((x, y) => x.start.localeCompare(y.start)).at(-1)!, today),
      text: `Usually cheaper in ${when}${ev ? ` (${ev.name})` : ''}: dropped then in ${yearsText(years)}, by about ${pct}%`,
    };
  }

  // A full year tracked: its clearest low.
  if (trackedDays < 365) return null;
  const lastYear = ds.filter((d) => Date.parse(`${d.start}T00:00:00Z`) >= now.getTime() - 365 * DAY && d.pct >= LAST_YEAR_PCT);
  const deepest = lastYear.sort((a, b) => b.pct - a.pct)[0];
  if (!deepest) return null;
  const ev = eventOf([deepest]);
  const when = halfMonthLabel(deepest.bucket);
  return {
    kind: 'last_year', when, bucket: deepest.bucket, event: ev ? { id: ev.id, name: ev.name } : null, years: [deepest.year], pct: Math.round(deepest.pct),
    next: nextWindow(ev, deepest, today),
    text: `Cheapest last year in ${when}${ev ? ` (${ev.name})` : ''}: ${formatCents(deepest.priceCents)}, about ${Math.round(deepest.pct)}% under its usual price`,
  };
}

/** Days until the season's next window starts (0 or less: it's on now). */
export const daysUntil = (s: Season, now: Date, tz: string) =>
  Math.round((Date.parse(`${s.next.start}T00:00:00Z`) - Date.parse(`${localDate(partsIn(now, tz))}T00:00:00Z`)) / DAY);
