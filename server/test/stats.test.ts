import { describe, expect, test } from 'vitest';
import { priceStats, statsLine } from '../src/stats.ts';
import type { HistoryRow } from '../src/repo.ts';
import type { Stock } from '@pricewatch/shared';

const T0 = Date.UTC(2026, 0, 1);
const day = (d: number) => new Date(T0 + d * 86_400_000).toISOString();
let id = 0;
/** [day, price (null = hidden), stock?, source?] → history rows */
const rows = (...r: [number, number | null, Stock?, string?][]): HistoryRow[] =>
  r.map(([d, p, stock = 'in_stock', source = 'server']) => ({ id: ++id, item_id: 1, observed_at: day(d), price_cents: p, was_price_cents: null, stock, source }));
const win = (s: ReturnType<typeof priceStats>, d: number | 'all') => s.windows.find((w) => w.days === d)!;

describe('price stats', () => {
  test('no server history: empty', () => {
    expect(priceStats(rows([0, 100, 'in_stock', 'extension']), day(1))).toMatchObject({ since: null, windows: [], note: null });
  });

  test('time-weighted: each price lasts until the next change, the last until the last good check', () => {
    // $100 for 10 days, $80 for 2, then $100 until day 30.
    const s = priceStats(rows([0, 10000], [10, 8000], [12, 10000]), day(30));
    expect(s).toMatchObject({ since: day(0), trackedDays: 30, currentCents: 10000, currentSince: day(12), daysAtCurrent: 18, lastThisLowAt: day(12) }); // the $80 stretch ended on day 12
    expect(win(s, 'all')).toMatchObject({ lowCents: 8000, highCents: 10000, typicalCents: 10000, lowAt: day(10), complete: true });
    expect(win(s, 30)).toMatchObject({ complete: true, lowCents: 8000 });
    expect(win(s, 90)).toMatchObject({ complete: false });
  });

  test('typical is the time-weighted median, not the mean', () => {
    // $50 for 1 day, $100 for 9 days: typical $100 (mean would be $95).
    expect(win(priceStats(rows([0, 5000], [1, 10000]), day(10)), 'all').typicalCents).toBe(10000);
    // 6 days at $60, 4 at $100: $60.
    expect(win(priceStats(rows([0, 6000], [6, 10000]), day(10)), 'all').typicalCents).toBe(6000);
  });

  test('windows clip to their start', () => {
    // $50 until day 60, then $90 until day 100: the 30-day window only saw $90.
    const s = priceStats(rows([0, 5000], [60, 9000]), day(100));
    expect(win(s, 30)).toMatchObject({ lowCents: 9000, highCents: 9000, typicalCents: 9000 });
    expect(win(s, 90)).toMatchObject({ lowCents: 5000, complete: true });
  });

  test('out-of-stock stretches and hidden prices do not count', () => {
    const s = priceStats(rows([0, 10000], [5, 3000, 'out_of_stock'], [6, null, 'out_of_stock'], [8, 9000]), day(10));
    expect(win(s, 'all')).toMatchObject({ lowCents: 9000, highCents: 10000 });
    expect(s.note).toBe('Lowest since tracking began (10 days)');
  });

  test('currently out of stock: no current price, no note', () => {
    const s = priceStats(rows([0, 10000], [5, null, 'out_of_stock']), day(6));
    expect(s).toMatchObject({ currentCents: null, currentSince: null, note: null });
  });

  test('a stock-only change keeps the current stretch going', () => {
    const s = priceStats(rows([0, 10000, 'unknown'], [3, 10000, 'in_stock']), day(5));
    expect(s.currentSince).toBe(day(0));
    expect(s.daysAtCurrent).toBe(5);
  });

  test('a listing whose checks stopped is measured to its last good check, not now', () => {
    expect(priceStats(rows([0, 10000]), day(2)).trackedDays).toBe(2);
  });
});

describe('notes: never claim more history than was tracked', () => {
  const note = (...r: [number, number | null, Stock?][]) => (end: number) => priceStats(rows(...r), day(end)).note;

  test('baseline or under a day of history: nothing', () => {
    expect(note([0, 10000])(5)).toBeNull();
    expect(priceStats(rows([0, 10000], [0.5, 9000]), new Date(T0 + 0.6 * 86_400_000).toISOString()).note).toBeNull();
  });
  test('lower than everything so far, 12 days tracked', () => {
    expect(note([0, 10000], [12, 9000])(12)).toBe('Lowest since tracking began (12 days)');
  });
  test('lower than the last 90 days but not ever, 200 days tracked', () => {
    // $50 on days 0-10, $100 until 150, then $80.
    expect(note([0, 5000], [10, 10000], [150, 8000])(150)).toBe('Lowest in 90 days');
  });
  test('only 50 days tracked: a 30-day claim, never a 90-day one', () => {
    expect(note([0, 5000], [10, 10000], [50, 8000])(50)).toBe('Lowest in 30 days');
  });
  test('over a year', () => {
    expect(note([0, 10000], [400, 9000])(400)).toBe('Lowest in over a year (tracked 400 days)');
  });
  test('matches an earlier low', () => {
    expect(note([0, 8000], [5, 10000], [9, 8000])(9)).toBe('Matches the lowest since tracking began (9 days)');
    expect(note([0, 5000], [10, 8000], [20, 10000], [45, 8000])(45)).toBe('Matches the 30-day low');
  });
  test('not notable: nothing', () => {
    expect(note([0, 5000], [10, 8000], [40, 7000], [45, 9000])(45)).toBeNull();
  });
});

test('summary line uses the longest complete window', () => {
  expect(statsLine(priceStats(rows([0, 10000], [10, 8000], [12, 10000]), day(40)))).toBe('Low (30 d) $80 · typical $100 · this price 28 days');
  expect(statsLine(priceStats(rows([0, 10000], [3, 9000]), day(5)))).toBe('Low (since tracking began, 5 days) $90 · typical $100 · this price 2 days');
  expect(statsLine(priceStats([], null))).toBeNull();
  expect(statsLine(priceStats(rows([0, 10000], [0.2, 9000]), day(0.5)))).toBeNull(); // under a day
});
