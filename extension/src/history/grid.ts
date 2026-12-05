import type { Range, Series } from '../lib/types.ts';

export interface Grid {
  /** Local midnight of each day shown. */
  days: Date[];
  /** Per series, the price in effect at the end of each day; null = out of stock or not tracked yet. */
  values: (number | null)[][];
}

const DAY = 86_400_000;
const midnight = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d; };

/**
 * Put every store on one shared daily grid, so a hover on any day can list every
 * store's price that day. A change on day X shows from day X (the line steps there).
 */
export function buildGrid(series: Series[], range: Range, now = Date.now()): Grid {
  const today = midnight(now);
  let start: Date;
  if (range === 'all') {
    const first = Math.min(...series.flatMap((s) => s.points.map((p) => new Date(p.t).getTime())), now);
    start = midnight(first);
  } else {
    start = new Date(today.getTime() - (range - 1) * DAY);
    start.setHours(0, 0, 0, 0);
  }
  const days: Date[] = [];
  for (let d = new Date(start); d <= today; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) days.push(d);

  const values = series.map((s) => {
    const pts = s.points.filter((p) => p.source !== 'extension').map((p) => ({ t: new Date(p.t).getTime(), p }));
    let i = 0;
    let current: (typeof pts)[number]['p'] | undefined;
    return days.map((d) => {
      const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
      while (i < pts.length && pts[i]!.t < end) current = pts[i++]!.p;
      if (!current || current.stock === 'out_of_stock') return null;
      return current.priceCents;
    });
  });
  return { days, values };
}

/** Change points inside the range, newest first, for the table view. */
export function changes(series: Series[], from: Date) {
  return series
    .flatMap((s) => s.points.filter((p) => p.source !== 'extension' && new Date(p.t) >= from).map((p) => ({ store: s.store, ...p })))
    .sort((a, b) => b.t.localeCompare(a.t));
}
