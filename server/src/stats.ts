import type { HistoryRow } from './repo.ts';
import { formatCents } from '@pricewatch/shared';

/**
 * Sale-pattern statistics for one listing, from its server price history.
 *
 * price_history only has a row when the price or stock changed, so each row's
 * price lasts until the next row, and the last one until the last successful
 * check (not "now": a listing whose checks are failing hasn't been seen since).
 * Stretches where the item was out of stock (or its price was hidden) don't
 * count: nobody could buy at that price.
 *
 * Tracking only goes back to when the listing was added, so a window is only
 * claimed ("lowest in 90 days") once that many days have been tracked; before
 * that it's "lowest since tracking began (N days)".
 */

export const WINDOWS = [30, 90, 365] as const;
const DAY = 86_400_000;

export interface WindowStats {
  /** 30, 90, 365 or 'all' (since tracking began). */
  days: number | 'all';
  /** True when the whole window has been tracked. */
  complete: boolean;
  lowCents: number | null;
  highCents: number | null;
  /** Time-weighted median: the price it sat at for the middle of the window. */
  typicalCents: number | null;
  /** When the low last applied (start of its most recent stretch). */
  lowAt: string | null;
}

export interface PriceStats {
  /** First server observation. */
  since: string | null;
  trackedDays: number;
  currentCents: number | null;
  /** Start of the current price's unbroken stretch, and how long that is. */
  currentSince: string | null;
  daysAtCurrent: number;
  /** End of the latest earlier stretch at or below today's price; null if it has never been this low. */
  lastThisLowAt: string | null;
  windows: WindowStats[];
  /** One line for alerts and the popup, e.g. "Lowest in 90 days". Null when nothing notable. */
  note: string | null;
}

interface Seg { from: number; to: number; price: number }

const days = (ms: number) => ms / DAY;
const iso = (t: number) => new Date(t).toISOString();

/** Time-weighted median of segments; zero-length segments count as a moment. */
function weightedMedian(segs: Seg[]): number | null {
  if (!segs.length) return null;
  const w = segs.map((s) => ({ price: s.price, w: Math.max(s.to - s.from, 0) }));
  const total = w.reduce((a, x) => a + x.w, 0);
  if (total === 0) return [...w].sort((a, b) => a.price - b.price)[Math.floor((w.length - 1) / 2)]!.price;
  const sorted = [...w].sort((a, b) => a.price - b.price);
  let acc = 0;
  for (const x of sorted) { acc += x.w; if (acc >= total / 2) return x.price; }
  return sorted[sorted.length - 1]!.price;
}

function windowStats(segs: Seg[], start: number, d: number | 'all', complete: boolean): WindowStats {
  const inside = segs.filter((s) => s.to >= start).map((s) => ({ ...s, from: Math.max(s.from, start) }));
  if (!inside.length) return { days: d, complete, lowCents: null, highCents: null, typicalCents: null, lowAt: null };
  const low = Math.min(...inside.map((s) => s.price));
  const lowSeg = [...inside].reverse().find((s) => s.price === low)!;
  return { days: d, complete, lowCents: low, highCents: Math.max(...inside.map((s) => s.price)), typicalCents: weightedMedian(inside), lowAt: iso(lowSeg.from) };
}

/**
 * @param rows   the listing's price_history rows, oldest first (server checks and
 *               readings while browsing count; the unconfirmed one from adding it doesn't)
 * @param lastOkAt  the listing's last good reading (check or visit)
 */
export function priceStats(rows: HistoryRow[], lastOkAt: string | null): PriceStats {
  const server = rows.filter((r) => r.source === 'server' || r.source === 'browse');
  const empty: PriceStats = { since: null, trackedDays: 0, currentCents: null, currentSince: null, daysAtCurrent: 0, lastThisLowAt: null, windows: [], note: null };
  if (!server.length) return empty;

  const first = Date.parse(server[0]!.observed_at);
  const lastRow = Date.parse(server[server.length - 1]!.observed_at);
  const end = Math.max(lastOkAt ? Date.parse(lastOkAt) : lastRow, lastRow);
  const buyable = (r: HistoryRow) => r.price_cents !== null && r.stock !== 'out_of_stock';

  const segs: Seg[] = [];
  server.forEach((r, i) => {
    if (!buyable(r)) return;
    const to = i + 1 < server.length ? Date.parse(server[i + 1]!.observed_at) : end;
    segs.push({ from: Date.parse(r.observed_at), to, price: r.price_cents! });
  });

  const last = server[server.length - 1]!;
  const current = buyable(last) ? last.price_cents : null;
  // The current price's stretch: back through rows with the same buyable price.
  let sinceIdx = server.length - 1;
  if (current !== null) while (sinceIdx > 0 && buyable(server[sinceIdx - 1]!) && server[sinceIdx - 1]!.price_cents === current) sinceIdx--;
  const currentSince = current !== null ? Date.parse(server[sinceIdx]!.observed_at) : null;

  const prior = currentSince !== null ? segs.filter((s) => s.from < currentSince) : segs;
  const lastThisLow = current !== null ? [...prior].reverse().find((s) => s.price <= current) : undefined;

  const tracked = days(end - first);
  const windows = [
    ...WINDOWS.map((d) => windowStats(segs, end - d * DAY, d, tracked >= d)),
    windowStats(segs, first, 'all', true),
  ];

  return {
    since: iso(first), trackedDays: tracked, currentCents: current,
    currentSince: currentSince !== null ? iso(currentSince) : null,
    daysAtCurrent: currentSince !== null ? days(end - currentSince) : 0,
    lastThisLowAt: lastThisLow ? iso(Math.min(lastThisLow.to, currentSince!)) : null,
    windows,
    note: current !== null ? lowNote(current, prior, end, tracked) : null,
  };
}

const daysText = (d: number) => (d < 1 ? 'less than a day' : `${Math.floor(d)} day${Math.floor(d) === 1 ? '' : 's'}`);

/**
 * How today's price compares with what came before it. Strictly lower beats
 * "matches". The longest fully tracked window wins; lower than everything
 * before is "since tracking began" (with how long that is).
 */
export function lowNote(current: number, prior: Seg[], end: number, tracked: number): string | null {
  if (!prior.length) return null; // nothing to compare with (e.g. the baseline)
  if (tracked < 1) return null;    // "lowest in the last few hours" says nothing
  const minSince = (start: number) => {
    const p = prior.filter((s) => s.to > start);
    return p.length ? Math.min(...p.map((s) => s.price)) : null;
  };
  const allLow = Math.min(...prior.map((s) => s.price));
  const full = [...WINDOWS].reverse().filter((d) => tracked >= d);
  const longest = full[0];
  if (current < allLow) return longest === 365 ? `Lowest in over a year (tracked ${daysText(tracked)})` : `Lowest since tracking began (${daysText(tracked)})`;
  for (const d of full) { const m = minSince(end - d * DAY); if (m !== null && current < m) return `Lowest in ${d} days`; }
  if (current === allLow) return `Matches the lowest since tracking began (${daysText(tracked)})`;
  for (const d of full) { const m = minSince(end - d * DAY); if (m !== null && current === m) return `Matches the ${d}-day low`; }
  return null;
}

/** Compact one-liner for the popup: "Low (90 d) $89 · typical $99 · this price 3 days". */
export function statsLine(s: PriceStats): string | null {
  if (!s.since || s.trackedDays < 1) return null; // a few hours of history says nothing yet
  const w = [...s.windows].reverse().find((x) => x.complete && x.days !== 'all') ?? s.windows.find((x) => x.days === 'all')!;
  const label = w.days === 'all' ? `since tracking began, ${daysText(s.trackedDays)}` : `${w.days} d`;
  const parts = [`Low (${label}) ${w.lowCents !== null ? formatCents(w.lowCents) : '–'}`];
  if (w.typicalCents !== null) parts.push(`typical ${formatCents(w.typicalCents)}`);
  if (s.currentCents !== null) parts.push(`this price ${daysText(s.daysAtCurrent)}`);
  return parts.join(' · ');
}
