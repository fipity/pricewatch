import { describe, expect, test } from 'vitest';
import { buildReport, reportAlertText, SaleReports, savedReport, savedReports } from '../src/salereport.ts';
import { SALES } from '../src/sales.ts';
import { recordCheck } from '../src/record.ts';
import type { Alert } from '../src/alerts.ts';
import { newItem, ok, silentLog, testConfig, testRepo } from './helpers.ts';

const cfg = testConfig({ SALES: 'on', RETRY_DELAYS_SECONDS: '' });
const H = 3_600_000;
const syd = (date: string, h = 12, m = 0) => new Date(Date.parse(`${date}T00:00:00Z`) + (h - 11) * H + m * 60_000);
const boxing = SALES.find((s) => s.id === 'boxing-day')!;

/** A product per listing, priced on Sydney dates. */
function setup() {
  const repo = testRepo();
  let n = 0;
  const listing = (store: string, domain: string, name: string, prices: [string, number][], added = prices[0]![0]) => {
    const { id } = repo.createItem(newItem({ url: `https://www.${domain}/p/${++n}`, store, domain, title: name }), syd(added));
    for (const [d, c] of prices) recordCheck(repo, cfg, id, ok({ priceCents: c }), 'schedule', syd(d), syd(d));
    return id;
  };
  const ids = {
    newLow: listing('JB Hi-Fi', 'jbhifi.com.au', 'Headphones', [['2026-11-01', 38000], ['2026-12-01', 40000], ['2026-12-26', 35000], ['2027-01-03', 40000]]),
    matched: listing('Myer', 'myer.com.au', 'Kettle', [['2026-11-01', 15000], ['2026-12-01', 20000], ['2026-12-24', 15000]]),
    dropped: listing('Officeworks', 'officeworks.com.au', 'Monitor', [['2026-11-01', 8000], ['2026-12-01', 10000], ['2026-12-27', 9000], ['2027-01-05', 8500]]),
    same: listing('Bunnings', 'bunnings.com.au', 'Drill', [['2026-12-01', 20000]]),
    up: listing('Scorptec', 'scorptec.com.au', 'SSD', [['2026-12-01', 15000], ['2026-12-28', 16000]]),
    added: listing('Amazon AU', 'amazon.com.au', 'Cable', [['2026-12-27', 2000]]),
    paused: listing('Centre Com', 'centrecom.com.au', 'Mouse', [['2026-12-01', 5000], ['2026-12-26', 4000]]),
  };
  repo.db.prepare('UPDATE items SET paused = 1 WHERE id = ?').run(ids.paused);
  return { repo, ids };
}

describe('after-sale report', () => {
  test('each listing: before, lowest during (and when), now, and a verdict; paused left out; Myer still on', () => {
    const { repo, ids } = setup();
    const r = buildReport(repo, cfg, boxing, 2026, syd('2027-01-05', 18));
    expect(r).toMatchObject({ key: 'boxing-day-2026', name: 'Boxing Day sales', start: '2026-12-23', end: '2027-01-04',
      counts: { new_low: 1, matched_low: 1, dropped: 1, went_up: 1, no_change: 1, added: 1 } });
    const by = Object.fromEntries(r.lines.map((l) => [l.itemId, l]));
    expect(by[ids.newLow]).toMatchObject({ verdict: 'new_low', beforeCents: 40000, lowCents: 35000, lowOn: '2026-12-26', priorLowCents: 38000, nowCents: 40000, cheaperNow: false });
    expect(by[ids.matched]).toMatchObject({ verdict: 'matched_low', beforeCents: 20000, lowCents: 15000, lowOn: '2026-12-24', stillOnUntil: '2027-01-10' });
    expect(by[ids.dropped]).toMatchObject({ verdict: 'dropped', beforeCents: 10000, lowCents: 9000, priorLowCents: 8000, nowCents: 8500, cheaperNow: true });
    expect(by[ids.same]).toMatchObject({ verdict: 'no_change', beforeCents: 20000, lowCents: 20000, lowOn: '2026-12-23' });
    expect(by[ids.up]).toMatchObject({ verdict: 'went_up', lowCents: 15000 });
    expect(by[ids.added]).toMatchObject({ verdict: 'added', beforeCents: null, lowCents: 2000 });
    expect(by[ids.paused]).toBeUndefined();
    expect(r.lines.map((l) => l.verdict)).toEqual(['new_low', 'matched_low', 'dropped', 'went_up', 'no_change', 'added']);
    expect(reportAlertText(r)).toEqual({ title: 'Boxing Day sales 2026: how it went', message: [
      '1 new low, 1 back to earlier lows, 1 dropped, 1 went up, 1 no change, 1 added during the sale.',
      'Headphones at JB Hi-Fi: $400 → $350 on 26 Dec (new low)',
      'Kettle at Myer: $200 → $150 on 24 Dec (back to an earlier low)',
      'Monitor at Officeworks: $100 → $90 on 27 Dec (dropped), $85 now',
    ].join('\n') });
  });

  test('built once at 18:00 the day after, stored unchanged, one alert; within 3 days if the server was down', async () => {
    const { repo, ids } = setup();
    const sent: Alert[] = [];
    const reports = new SaleReports(repo, cfg, async (a) => { sent.push(a); }, silentLog);
    expect(await reports.tick(syd('2027-01-04', 20))).toEqual([]);
    expect(await reports.tick(syd('2027-01-05', 17, 59))).toEqual([]);
    expect((await reports.tick(syd('2027-01-05', 18))).map((r) => r.key)).toEqual(['boxing-day-2026']);
    expect(sent).toMatchObject([{ kind: 'sale_report', dedupeKey: 'sale_report:boxing-day-2026', title: 'Boxing Day sales 2026: how it went' }]);
    recordCheck(repo, cfg, ids.same, ok({ priceCents: 10000 }), 'schedule', syd('2027-01-06'), syd('2027-01-06'));
    expect(await reports.tick(syd('2027-01-06', 19))).toEqual([]);
    expect(savedReport(repo, 'boxing-day-2026')!.counts.no_change).toBe(1); // a later price doesn't change it
    expect(savedReports(repo).map((r) => r.key)).toEqual(['boxing-day-2026']);
    expect(sent).toHaveLength(1);

    const late = setup();
    const r2 = new SaleReports(late.repo, cfg, async () => {}, silentLog);
    expect(await r2.tick(syd('2027-01-09', 9))).toEqual([]); // more than 3 days after: skipped
    expect((await r2.tick(syd('2027-01-08', 9))).length).toBe(1);
  });

  test('nothing dropped: stored, no alert; Prime Day only covers Amazon; SALES=off builds nothing', async () => {
    const repo = testRepo();
    const { id } = repo.createItem(newItem(), syd('2026-12-01'));
    recordCheck(repo, cfg, id, ok({ priceCents: 10000 }), 'schedule', syd('2026-12-01'), syd('2026-12-01'));
    const sent: Alert[] = [];
    await new SaleReports(repo, cfg, async (a) => { sent.push(a); }, silentLog).tick(syd('2027-01-05', 18));
    expect(savedReport(repo, 'boxing-day-2026')!.counts.no_change).toBe(1);
    expect(sent).toEqual([]);
    const prime = buildReport(repo, cfg, SALES.find((s) => s.id === 'prime-day')!, 2027, syd('2027-07-20'));
    expect(prime.lines).toEqual([]);
    expect(await new SaleReports(testRepo(), testConfig(), async () => {}, silentLog).tick(syd('2027-01-05', 18))).toEqual([]);
  });
});
