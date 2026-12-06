import { windowFor } from '../src/aftersales.ts';
import { describe, expect, test } from 'vitest';
import { buildSummary, summaryText, WeeklySummary, weekdayIn } from '../src/summary.ts';
import { recordCheck } from '../src/record.ts';
import type { Alert } from '../src/alerts.ts';
import { fail, newItem, ok, silentLog, testConfig, testRepo } from './helpers.ts';
import type { ItemRow, Repo } from '../src/repo.ts';

const cfg = testConfig({ RETRY_DELAYS_SECONDS: '', PUBLIC_URL: 'https://pricewatch.example.ts.net' });
// Sunday 13 Dec 2026, 18:00 in Sydney (AEDT, UTC+11).
const NOW = new Date('2026-12-13T07:00:00.000Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

let n = 0;
function listing(repo: Repo, title: string, store = 'JB Hi-Fi', domain = 'jbhifi.com.au') {
  n++;
  return repo.createItem(newItem({ url: `https://www.${domain}/products/${n}`, store, domain, title }), daysAgo(40));
}
/** Server checks at these days ago: [days, cents, stock?]. */
function checks(repo: Repo, id: number, ...pts: [number, number, ('in_stock' | 'out_of_stock')?][]) {
  for (const [d, c, s] of pts) recordCheck(repo, cfg, id, ok({ priceCents: c, stock: s ?? 'in_stock' }), 'schedule', daysAgo(d), daysAgo(d));
}

function week() {
  const repo = testRepo();
  const drop = listing(repo, 'Sony WH-1000XM6');
  checks(repo, drop.id, [20, 45000], [3, 39900], [0.1, 39900]);
  const low = listing(repo, 'Fellowes Stapler', 'Officeworks', 'officeworks.com.au');
  checks(repo, low.id, [30, 2400], [10, 2100], [1, 2100]);
  const back = listing(repo, 'Ryobi Drill', 'Bunnings', 'bunnings.com.au');
  checks(repo, back.id, [20, 9998], [5, 9998, 'out_of_stock'], [2, 9998], [0.2, 9998]);
  const failing = listing(repo, 'UniFi Switch', 'Scorptec', 'scorptec.com.au');
  checks(repo, failing.id, [20, 9700], [4, 9700]);
  for (const d of [2, 1, 0.5]) recordCheck(repo, cfg, failing.id, { ...fail('timeout'), error: 'Timeout 45000ms exceeded' }, 'schedule', daysAgo(d), daysAgo(d));
  const stale = listing(repo, 'Old Price', 'Myer', 'myer.com.au');
  checks(repo, stale.id, [30, 5000], [10, 4000]); // dropped, but last read 10 days ago
  const paused = listing(repo, 'Paused Thing');
  checks(repo, paused.id, [20, 5000], [2, 4000]);
  repo.updateItem(paused.id, { paused: 1 });
  // A find that finished this week, with one listing not tracked yet.
  const run = Number(repo.db.prepare("INSERT INTO find_runs (group_id, status, created_at, finished_at, auto) VALUES (?, 'done', ?, ?, 1)").run(low.group_id, daysAgo(2).toISOString(), daysAgo(2).toISOString()).lastInsertRowid);
  repo.db.prepare("INSERT INTO find_results (run_id, store_id, store, url, title, price_cents, match, reason, score) VALUES (?, 'amazon-au', 'Amazon AU', 'https://www.amazon.com.au/dp/X', 'Stapler', 1900, 'strong', 'gtin', 1)").run(run);
  return { repo, drop, low, back, failing, stale, paused, run };
}

describe('what goes in it', () => {
  test('drops, lows, back in stock, finds, not checking; old prices and paused listings left out', () => {
    const w = week();
    const s = buildSummary(w.repo, cfg, {}, NOW);
    expect(s.drops.map((e) => [e.name, e.fromCents, e.priceCents, e.pct, e.note])).toEqual([['Sony WH-1000XM6', 45000, 39900, 11.3, 'Lowest since tracking began (19 days)']]);
    expect(s.lows.map((e) => [e.name, e.note])).toEqual([['Fellowes Stapler', 'Lowest since tracking began (29 days)']]);
    expect(s.backInStock.map((e) => e.name)).toEqual(['Ryobi Drill']);
    expect(s.failing.map((e) => [e.name, e.error, e.failStreak])).toEqual([['UniFi Switch', 'Timeout 45000ms exceeded', 3]]);
    expect(s.finds).toEqual([expect.objectContaining({ findId: w.run, name: 'Fellowes Stapler', stores: 1, cheapestCents: 1900, cheapestStore: 'Amazon AU', auto: true })]);
    expect(s.health).toEqual({ ok: true, lines: [expect.stringMatching(/^All well: \d+ checks this week \(3 failed\)\.$/)] });
    expect(s.empty).toBe(false);
  });

  test('a find whose listings were all tracked is no news', () => {
    const w = week();
    w.repo.createItem(newItem({ url: 'https://www.amazon.com.au/dp/X', store: 'Amazon AU', domain: 'amazon.com.au', title: 'Stapler', groupId: w.low.group_id }));
    expect(buildSummary(w.repo, cfg, {}, NOW).finds).toEqual([]);
  });

  test('"lowest since tracking began" needs two weeks of tracking; "lowest in 30 days" isn’t news', () => {
    const repo = testRepo();
    const young = listing(repo, 'Young');
    repo.db.prepare('UPDATE items SET created_at = ? WHERE id = ?').run(daysAgo(10).toISOString(), young.id);
    checks(repo, young.id, [10, 5000], [5, 4500], [1, 4500]);
    expect(buildSummary(repo, cfg, {}, NOW).lows).toEqual([]);
  });

  test('a quiet week is empty; problems with pricewatch itself are never quiet', () => {
    const repo = testRepo();
    const it = listing(repo, 'Steady');
    checks(repo, it.id, [20, 5000], [1, 5000]);
    const quiet = buildSummary(repo, cfg, {}, NOW);
    expect(quiet.empty).toBe(true);
    const sick = buildSummary(repo, cfg, {
      health: () => ({ unwell: true, since: daysAgo(1).toISOString(), reasons: ['stale'], details: ['Nothing checked for 14 hours'], checkedAt: null }),
      backup: () => ({ enabled: true, last: null, error: { at: daysAgo(1).toISOString(), error: '/backups doesn’t exist' } }),
    }, NOW);
    expect(sick.empty).toBe(false);
    expect(sick.health).toEqual({ ok: false, lines: ['pricewatch is unwell: Nothing checked for 14 hours', 'The last backup failed: /backups doesn’t exist'] });
  });
});

describe('the alert text', () => {
  test('a title that counts, short sections, the health line last', () => {
    const w = week();
    const { title, message } = summaryText(buildSummary(w.repo, cfg, { backup: () => ({ enabled: true, last: { at: daysAgo(0.6).toISOString(), file: 'x.db' }, error: null }) }, NOW), NOW);
    expect(title).toBe('Your week: 1 price drop, 1 low price, 1 back in stock, 1 new find, 1 not checking');
    expect(message.split('\n')).toEqual([
      'Price drops',
      '• Sony WH-1000XM6 at JB Hi-Fi: $450 → $399 (−11.3%), lowest since tracking began (19 days)',
      'At a low',
      '• Fellowes Stapler at Officeworks: $21, lowest since tracking began (29 days)',
      'Back in stock',
      '• Ryobi Drill at Bunnings: $99.98',
      'Found at other stores',
      '• Fellowes Stapler: 1 store, from $19 at Amazon AU',
      'Not checking',
      '• UniFi Switch at Scorptec: Timeout 45000ms exceeded (last worked 4 days ago)',
      expect.stringMatching(/^All well: \d+ checks this week \(3 failed\), last backup Sun, 13 Dec, 3:36 am\.$/),
    ]);
  });

  test('long sections stop at 5 with "…and N more"', () => {
    const repo = testRepo();
    for (let i = 0; i < 7; i++) { const it = listing(repo, `Thing ${i}`); checks(repo, it.id, [20, 1000 + i], [2, 900]); }
    const { message } = summaryText(buildSummary(repo, cfg, {}, NOW), NOW);
    expect(message.split('\n').filter((l) => l.startsWith('•'))).toHaveLength(6);
    expect(message).toContain('• …and 2 more');
  });
});

describe('the schedule', () => {
  const at = (local: string) => new Date(`${local}+11:00`);
  function weekly(over: Record<string, string> = {}) {
    const w = week();
    const sent: Alert[] = [];
    const ws = new WeeklySummary(w.repo, { ...cfg, ...testConfig({ PUBLIC_URL: 'https://pricewatch.example.ts.net', ...over }) }, {}, async (a) => { sent.push(a); }, silentLog);
    return { ...w, ws, sent };
  }

  test('Sunday 18:00 local, once; after that time if the server was off; a link to #/summary', async () => {
    const t = weekly();
    expect(weekdayIn(at('2026-12-13T18:00:00'), 'Australia/Sydney')).toBe('sun');
    expect(await t.ws.tick(at('2026-12-12T18:00:00'))).toBeNull(); // Saturday
    expect(await t.ws.tick(at('2026-12-13T17:59:00'))).toBeNull();
    expect(t.ws.nextAt(at('2026-12-13T17:59:00'))).toBe(at('2026-12-13T18:00:00').toISOString());
    const a = (await t.ws.tick(at('2026-12-13T20:30:00')))!;
    expect(a).toMatchObject({ kind: 'summary', priority: 'default', dedupeKey: 'summary:2026-12-13', url: 'https://pricewatch.example.ts.net/#/summary' });
    expect(a.title).toMatch(/^Your week: /);
    expect(t.sent).toHaveLength(1);
    expect(await t.ws.tick(at('2026-12-13T21:00:00'))).toBeNull();
    expect(t.ws.nextAt(at('2026-12-13T21:00:00'))).toBe(at('2026-12-20T18:00:00').toISOString());
  });

  test('nothing to say: not sent (and not tried again that day)', async () => {
    const repo = testRepo();
    const it = listing(repo, 'Steady');
    checks(repo, it.id, [20, 5000], [1, 5000]);
    const sent: Alert[] = [];
    const ws = new WeeklySummary(repo, cfg, {}, async (a) => { sent.push(a); }, silentLog);
    expect(await ws.tick(at('2026-12-13T18:00:00'))).toBeNull();
    expect(await ws.tick(at('2026-12-13T18:01:00'))).toBeNull();
    expect(sent).toEqual([]);
  });

  test('SUMMARY_DAY, SUMMARY_TIME and SUMMARY=off', async () => {
    const mon = weekly({ SUMMARY_DAY: 'Monday', SUMMARY_TIME: '07:30' });
    expect(await mon.ws.tick(at('2026-12-13T18:00:00'))).toBeNull();
    expect(await mon.ws.tick(at('2026-12-14T07:30:00'))).not.toBeNull();
    const off = weekly({ SUMMARY: 'off' });
    expect(await off.ws.tick(at('2026-12-13T18:00:00'))).toBeNull();
    expect(off.ws.nextAt()).toBeNull();
    expect(() => testConfig({ SUMMARY_DAY: 'someday' })).toThrow(/SUMMARY_DAY/);
  });
});

describe('sales coming up', () => {
  test('a listing whose own past years say a sale starts within 3 weeks; not before', () => {
    const repo = testRepo();
    const it = repo.createItem(newItem({ url: 'https://www.jbhifi.com.au/products/bf', title: 'BF Telly' }));
    const at = (d: string) => new Date(`${d}T12:00:00+11:00`);
    for (const [d, c] of [['2024-08-01', 100000], ['2024-11-25', 80000], ['2024-12-03', 100000], ['2025-11-24', 85000], ['2025-12-02', 100000], ['2026-10-30', 100000]] as const) {
      recordCheck(repo, cfg, it.id, ok({ priceCents: c }), 'schedule', at(d), at(d));
    }
    // Sunday 8 Nov 2026: Black Friday week starts Mon 23 Nov, 15 days away.
    const s = buildSummary(repo, cfg, {}, at('2026-11-08'));
    expect(s.soon.map((e) => [e.name, e.startsIn, e.startsOn])).toEqual([['BF Telly', 15, '2026-11-23']]);
    expect(s.empty).toBe(false);
    const { title, message } = summaryText(s, at('2026-11-08'));
    expect(title).toBe('Your week: 1 sale coming up');
    expect(message).toContain('Sales coming up\n• BF Telly at JB Hi-Fi: usually cheaper in late November (Black Friday): dropped then in 2024 and 2025, by about 18% (from Mon, 23 Nov)');
    // Four weeks out: not yet.
    expect(buildSummary(repo, cfg, {}, at('2026-10-25')).soon).toEqual([]);
  });
});

describe('check these', () => {
  test('a listing that may be a different item is listed until it’s resolved', () => {
    const repo = testRepo();
    const a = repo.createItem(newItem({ url: 'https://www.jbhifi.com.au/products/xm6', title: 'Sony WH-1000XM6 Headphones Black', gtin: '4548736162624' }));
    repo.createItem(newItem({ url: 'https://www.officeworks.com.au/p/xm6', store: 'Officeworks', domain: 'officeworks.com.au', title: 'Sony WH-1000XM6 Headphones', gtin: '4548736162624', groupId: a.group_id }));
    const m = repo.createItem(newItem({ url: 'https://www.myer.com.au/p/xm5', store: 'Myer', domain: 'myer.com.au', title: 'WH-1000XM5 Premium Noise Cancelling Wireless Over-Ear Headphones', groupId: a.group_id }));
    const s = buildSummary(repo, cfg, {});
    expect(s.check.map((e) => [e.itemId, e.reason])).toEqual([[m.id, 'WH-1000XM5 here, WH-1000XM6 on the others']]);
    expect(s.empty).toBe(false);
    const { title, message } = summaryText(s);
    expect(title).toContain('1 to check');
    expect(message).toContain('Check these: maybe a different item\n• WH-1000XM5 Premium Noise Cancelling Wireless Over-Ear Headp… at Myer: WH-1000XM5 here, WH-1000XM6 on the others');
    repo.updateItem(m.id, { identity_ok: '|' });
    expect(buildSummary(repo, cfg, {}).check).toEqual([]);
  });
});

describe('since you bought', () => {
  test('under the price paid while watched, or the returns window ending within a week; not otherwise', () => {
    const repo = testRepo();
    const now = new Date('2026-12-06T08:00:00Z'); // Sunday evening in Sydney
    const mk = (slug: string, store: string, domain: string, price: number) => {
      const it = repo.createItem(newItem({ url: `https://www.${domain}/p/${slug}`, store, domain, title: slug }), now);
      recordCheck(repo, cfg, it.id, ok({ priceCents: price }), 'schedule', now, now);
      return repo.item(it.id)!;
    };
    const buy = (it: ItemRow, cents: number, on: string) => repo.addPurchase(it.id, cents, on, JSON.stringify(windowFor(it, on)));
    const cheaper = mk('cheaper', 'Officeworks', 'officeworks.com.au', 37900); buy(cheaper, 41800, '2026-12-03');
    const ending = mk('ending', 'JB Hi-Fi', 'jbhifi.com.au', 50000); buy(ending, 50000, '2026-11-08'); // until 8 Dec
    const quiet = mk('quiet', 'JB Hi-Fi', 'jbhifi.com.au', 50000); buy(quiet, 50000, '2026-12-01');
    const s = buildSummary(repo, cfg, {}, now);
    expect(s.bought.map((e) => [e.itemId, e.returns, e.endsSoon])).toEqual([[cheaper.id, 'returns until 2 Jan', false], [ending.id, 'returns until 8 Dec', true]]);
    expect(s.bought.some((e) => e.itemId === quiet.id)).toBe(false);
    const { title, message } = summaryText(s, now);
    expect(title).toContain('2 since you bought');
    expect(message).toContain('Since you bought\n• cheaper at Officeworks: $379 now, paid $418 on 3 Dec · returns until 2 Jan');
  });
});
