import { describe, expect, test } from 'vitest';
import { daysUntil, dips, EVENTS, halfMonth, halfMonthLabel, seasonFor } from '../src/seasons.ts';
import type { HistoryRow } from '../src/repo.ts';

const TZ = 'Australia/Sydney';
let id = 0;
/** A price history: [local date, cents, stock?] changes, read by the server at noon Sydney time. */
const hist = (...pts: [string, number | null, ('in_stock' | 'out_of_stock')?][]): HistoryRow[] =>
  pts.map(([d, c, s]) => ({ id: ++id, item_id: 1, observed_at: new Date(`${d}T12:00:00+11:00`).toISOString(), price_cents: c, was_price_cents: null, stock: s ?? 'in_stock', source: 'server' }));
const at = (d: string) => new Date(`${d}T12:00:00+11:00`);
const ev = (eid: string) => EVENTS.find((e) => e.id === eid)!;

describe('the calendar', () => {
  test('Black Friday week (Monday to Cyber Monday), Boxing Day into January, EOFY, Prime Day as announced or estimated', () => {
    expect(ev('black-friday').window(2026)).toEqual({ start: '2026-11-23', end: '2026-11-30', estimated: false }); // BF 27 Nov 2026
    expect(ev('black-friday').window(2025)).toEqual({ start: '2025-11-24', end: '2025-12-01', estimated: false }); // BF 28 Nov 2025
    expect(ev('boxing-day').window(2026)).toEqual({ start: '2026-12-26', end: '2027-01-03', estimated: false });
    expect(ev('eofy').window(2027)).toEqual({ start: '2027-06-01', end: '2027-06-30', estimated: false });
    expect(ev('prime-day').window(2025)).toEqual({ start: '2025-07-08', end: '2025-07-14', estimated: false });
    expect(ev('prime-day').window(2027).estimated).toBe(true);
  });
  test('half-months', () => {
    expect([halfMonth('2026-11-15'), halfMonth('2026-11-16'), halfMonth('2026-01-01')]).toEqual([20, 21, 0]);
    expect(halfMonthLabel(21)).toBe('late November');
  });
});

describe('dips', () => {
  test('5% or more under the 90 days before; small moves, out-of-stock stretches and the first two weeks don’t count', () => {
    const d = dips(hist(
      ['2025-01-01', 10000], ['2025-01-05', 8000], // too early to judge: no dip
      ['2025-01-10', 10000], ['2025-03-01', 9700], ['2025-03-10', 10000], // −3%: no dip
      ['2025-04-01', 7000, 'out_of_stock'], ['2025-04-10', 10000], // out of stock: no dip
      ['2025-05-01', 9000], ['2025-05-04', 8500], ['2025-05-08', 10000], // one dip, two steps: merged, at its lowest
    ), TZ, at('2025-06-01').getTime());
    expect(d.map((x) => [x.start, x.end, x.priceCents, x.pct])).toEqual([['2025-05-01', '2025-05-08', 8500, 15]]);
  });
});

describe('seasons', () => {
  const steady = (from: string): [string, number][] => [[from, 10000]];

  test('Black Friday two years running: "usually cheaper in late November (Black Friday)", next year’s dates', () => {
    const rows = hist(...steady('2024-08-01'),
      ['2024-11-25', 8000], ['2024-12-03', 10000],
      ['2025-11-24', 8500], ['2025-12-02', 10000]);
    const s = seasonFor(rows, TZ, at('2025-12-06'))!;
    expect(s).toMatchObject({ kind: 'repeat', when: 'late November', event: { id: 'black-friday', name: 'Black Friday' }, years: [2024, 2025], pct: 18, next: { start: '2026-11-23', end: '2026-11-30', estimated: false } });
    expect(s.text).toBe('Usually cheaper in late November (Black Friday): dropped then in 2024 and 2025, by about 18%');
    expect(daysUntil(s, at('2026-11-05'), TZ)).toBe(18);
  });

  test('one drop and less than a year: nothing claimed', () => {
    expect(seasonFor(hist(...steady('2025-03-01'), ['2025-11-25', 8000], ['2025-12-03', 10000]), TZ, at('2025-12-06'))).toBeNull();
    expect(seasonFor(hist(...steady('2025-03-01')), TZ, at('2026-06-01'))).toBeNull();
    expect(seasonFor([], TZ, at('2026-06-01'))).toBeNull();
  });

  test('a full year with one clear low: "cheapest last year in early June (EOFY sales)"', () => {
    const rows = hist(...steady('2025-01-01'), ['2025-06-05', 8800], ['2025-06-30', 10000]);
    const s = seasonFor(rows, TZ, at('2026-01-10'))!;
    expect(s).toMatchObject({ kind: 'last_year', when: 'early June', event: { id: 'eofy' }, years: [2025], pct: 12, next: { start: '2026-06-01', end: '2026-06-30', estimated: false } });
    expect(s.text).toBe('Cheapest last year in early June (EOFY sales): $88, about 12% under its usual price');
    // A 7% low isn't clear enough on one year's evidence.
    expect(seasonFor(hist(...steady('2025-01-01'), ['2025-06-05', 9300], ['2025-06-30', 10000]), TZ, at('2026-01-10'))).toBeNull();
  });

  test('Boxing Day sales that start in late December, two years', () => {
    const rows = hist(...steady('2023-09-01'), ['2023-12-26', 7900], ['2024-01-04', 10000], ['2024-12-27', 8200], ['2025-01-05', 10000]);
    expect(seasonFor(rows, TZ, at('2025-02-01'))).toMatchObject({ when: 'late December', event: { name: 'Boxing Day sales' }, years: [2023, 2024], next: { start: '2025-12-26' } });
  });

  test('Prime Day: mid July one year, early July the next (neighbouring half-months)', () => {
    const rows = hist(...steady('2024-03-01'), ['2024-07-16', 8500], ['2024-07-22', 10000], ['2025-07-08', 8000], ['2025-07-15', 10000]);
    const s = seasonFor(rows, TZ, at('2025-08-01'))!;
    expect(s).toMatchObject({ kind: 'repeat', event: { id: 'prime-day' }, years: [2024, 2025] });
    expect(s.when).toMatch(/July$/);
    expect(s.next.estimated).toBe(false); // 2026's dates were announced
  });

  test('a time of year without an event is still a season, unnamed', () => {
    const rows = hist(...steady('2024-01-01'), ['2024-09-02', 8500], ['2024-09-09', 10000], ['2025-09-03', 8700], ['2025-09-10', 10000]);
    const s = seasonFor(rows, TZ, at('2025-10-01'))!;
    expect(s).toMatchObject({ when: 'early September', event: null, next: { start: '2026-08-31', end: '2026-09-14', estimated: true } });
    expect(s.text).toBe('Usually cheaper in early September: dropped then in 2024 and 2025, by about 14%');
  });

  test('on sale all the time (more than a quarter of the time): no season', () => {
    const pts: [string, number][] = [['2024-01-01', 10000]];
    for (let y = 2024; y <= 2025; y++) for (let m = 1; m <= 12; m++) {
      const mm = String(m).padStart(2, '0');
      if (y === 2024 && m === 1) continue;
      pts.push([`${y}-${mm}-01`, 8500], [`${y}-${mm}-12`, 10000]);
    }
    expect(seasonFor(hist(...pts), TZ, at('2025-12-31'))).toBeNull();
  });

  test('the best-supported time wins: three Novembers beat two Junes', () => {
    const rows = hist(...steady('2023-01-01'),
      ['2023-06-05', 9000], ['2023-06-12', 10000], ['2024-06-05', 9000], ['2024-06-12', 10000],
      ['2023-11-27', 8000], ['2023-12-01', 10000], ['2024-11-26', 8000], ['2024-12-01', 10000], ['2025-11-25', 8000], ['2025-12-01', 10000]);
    const s = seasonFor(rows, TZ, at('2025-12-10'))!;
    expect(s).toMatchObject({ when: 'late November', years: [2023, 2024, 2025] });
    expect(s.text).toMatch(/dropped then in 2023, 2024 and 2025/);
  });
});
