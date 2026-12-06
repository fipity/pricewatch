import { describe, expect, test } from 'vitest';
import { getSaleChecking, intervalHours, nextSale, salesOn, setSaleChecking } from '../src/sales.ts';
import { recordCheck } from '../src/record.ts';
import { Scheduler } from '../src/scheduler.ts';
import { Alerter, type Alert } from '../src/alerts.ts';
import { SaleStart } from '../src/salestart.ts';
import { Watchdog } from '../src/watchdog.ts';
import { newItem, ok, silentLog, testConfig, testRepo } from './helpers.ts';

const cfg = testConfig({ SALES: 'on', RETRY_DELAYS_SECONDS: '' });
const H = 3_600_000;
/** A Sydney local time (AEDT, +11, in summer): `syd('2026-12-23', 0, 30)`. */
const syd = (date: string, h = 12, m = 0) => new Date(Date.parse(`${date}T00:00:00Z`) + (h - 11) * H + m * 60_000);
const on = (domain: string, date: string, h = 12) => salesOn(domain, syd(date, h), cfg).map((s) => s.id);

describe('sale windows (Sydney dates)', () => {
  test('Boxing Day: 23 Dec to 4 Jan; Myer to 10 Jan 2027 as published', () => {
    expect(on('www.jbhifi.com.au', '2026-12-22', 23)).toEqual([]);
    expect(on('www.jbhifi.com.au', '2026-12-23', 0)).toEqual(['boxing-day']);
    expect(on('www.jbhifi.com.au', '2027-01-04', 23)).toEqual(['boxing-day']);
    expect(on('www.jbhifi.com.au', '2027-01-05')).toEqual([]);
    expect(on('myer.com.au', '2027-01-10')).toEqual(['boxing-day']);
    expect(on('myer.com.au', '2027-01-11')).toEqual([]);
  });
  test('Black Friday 2026 (27 Nov): 15 Nov to 2 Dec; EOFY: 31 May to 30 June', () => {
    expect(on('officeworks.com.au', '2026-11-14')).toEqual([]);
    expect(on('officeworks.com.au', '2026-11-15')).toEqual(['black-friday']);
    expect(on('officeworks.com.au', '2026-12-02')).toEqual(['black-friday']);
    expect(on('officeworks.com.au', '2026-12-03')).toEqual([]);
    expect(on('bunnings.com.au', '2027-05-30')).toEqual([]);
    expect(on('bunnings.com.au', '2027-05-31')).toEqual(['eofy']);
    expect(on('bunnings.com.au', '2027-06-30')).toEqual(['eofy']);
  });
  test('Prime Day: Amazon only, from the day before', () => {
    expect(on('www.amazon.com.au', '2026-07-06')).toEqual(['prime-day']);
    expect(on('www.jbhifi.com.au', '2026-07-06')).toEqual([]);
  });
  test('SALES=off: no sales at all', () => {
    expect(salesOn('jbhifi.com.au', syd('2026-12-26'), testConfig())).toEqual([]);
  });
  test('the next sale after today', () => {
    expect(nextSale(syd('2026-12-06'), cfg.TIMEZONE)).toMatchObject({ id: 'boxing-day', start: '2026-12-23', end: '2027-01-04' });
  });
});

describe('checking during a sale', () => {
  test('every 2 hours during a sale, 6 outside it; the setting changes the rate or turns it off', () => {
    const repo = testRepo();
    const { id } = repo.createItem(newItem(), syd('2026-12-20'));
    const next = (at: Date) => { recordCheck(repo, cfg, id, ok({ priceCents: 10000 }), 'schedule', at, at); return (Date.parse(repo.item(id)!.next_check_at) - at.getTime()) / H; };
    expect(next(syd('2026-12-20'))).toBe(6);
    expect(next(syd('2026-12-26'))).toBe(2);
    setSaleChecking(repo.db, { enabled: true, hours: 1 });
    expect(next(syd('2026-12-26', 13))).toBe(1);
    setSaleChecking(repo.db, { enabled: false, hours: 1 });
    expect(next(syd('2026-12-26', 14))).toBe(6);
    expect(getSaleChecking(repo.db)).toEqual({ enabled: false, hours: 1 });
    expect(intervalHours(repo.db, 'jbhifi.com.au', testConfig(), syd('2026-12-26'))).toBe(6);
  });

  test('when a sale starts, checks already 6 hours out are brought forward to 2 hours after the last one', () => {
    const repo = testRepo();
    const { id } = repo.createItem(newItem(), syd('2026-12-22'));
    const paused = repo.createItem(newItem({ url: 'https://www.jbhifi.com.au/products/other' }), syd('2026-12-22')).id;
    recordCheck(repo, cfg, id, ok({ priceCents: 10000 }), 'schedule', syd('2026-12-22', 22), syd('2026-12-22', 22));
    recordCheck(repo, cfg, paused, ok({ priceCents: 10000 }), 'schedule', syd('2026-12-22', 22), syd('2026-12-22', 22));
    repo.db.prepare('UPDATE items SET paused = 1 WHERE id = ?').run(paused);
    const sched = new Scheduler(repo, cfg, async () => ok({}), silentLog);
    expect(sched.pullIn(syd('2026-12-22', 23))).toBe(0); // not on yet
    expect(sched.pullIn(syd('2026-12-23', 0, 10))).toBe(1);
    expect(repo.item(id)!.next_check_at).toBe(syd('2026-12-23', 0, 10).toISOString()); // 2 h after 22:00 has passed: now
    expect(repo.item(paused)!.next_check_at).toBe(syd('2026-12-23', 4).toISOString());
  });

  test('the watchdog calls it stale after 6 hours during a sale (12 otherwise)', async () => {
    const repo = testRepo();
    const { id } = repo.createItem(newItem(), syd('2026-12-25'));
    recordCheck(repo, cfg, id, ok({ priceCents: 10000 }), 'schedule', syd('2026-12-26', 0), syd('2026-12-26', 0));
    const dog = new Watchdog(repo, cfg, () => ({ lastError: null, lastOkAt: null }), async () => {}, silentLog, syd('2026-12-25'));
    expect((await dog.evaluate(syd('2026-12-26', 5, 50))).unwell).toBe(false);
    expect(await dog.evaluate(syd('2026-12-26', 6, 10))).toMatchObject({ unwell: true, reasons: ['stale'] });
  });
});

describe('alerts during a sale', () => {
  test('drop alerts name the sale, and say when the price is not its lowest', async () => {
    const repo = testRepo();
    const sent: Alert[] = [];
    const alerter = new Alerter(repo, cfg, async (a) => { sent.push(a); }, silentLog);
    const { id } = repo.createItem(newItem(), syd('2026-11-01'));
    const check = async (date: string, price: number) => alerter.onCheck(recordCheck(repo, cfg, id, ok({ priceCents: price }), 'schedule', syd(date), syd(date))!);
    await check('2026-11-01', 20000);
    await check('2026-11-03', 18900);
    await check('2026-11-10', 20000);
    await check('2026-12-24', 19500); // down, but not to its 3 Nov low
    expect(sent.at(-1)!.message.split('\n').at(-1)).toBe('Boxing Day sales: not its lowest, $189 on 3 Nov');
    await check('2026-12-26', 15000); // a new low: the stats note says so, the sale is named
    expect(sent.at(-1)!.message.split('\n').slice(-2)).toEqual([expect.stringMatching(/^Lowest since tracking began/), 'Boxing Day sales']);
  });

  test('the sale-start alert: once, at 18:00, only once something is down since before the sale', async () => {
    const repo = testRepo();
    const sent: Alert[] = [];
    const ss = new SaleStart(repo, cfg, async (a) => { sent.push(a); }, silentLog);
    const jb = repo.createItem(newItem({ title: 'Headphones' }), syd('2026-12-01')).id;
    const myer = repo.createItem(newItem({ url: 'https://www.myer.com.au/p/kettle', store: 'Myer', domain: 'myer.com.au', title: 'Kettle' }), syd('2026-12-01')).id;
    const amazon = repo.createItem(newItem({ url: 'https://www.amazon.com.au/dp/B0X', store: 'Amazon AU', domain: 'amazon.com.au', title: 'Cable' }), syd('2026-12-01')).id;
    for (const [i, p] of [[jb, 40000], [myer, 20000], [amazon, 2000]] as const) recordCheck(repo, cfg, i, ok({ priceCents: p }), 'schedule', syd('2026-12-22'), syd('2026-12-22'));
    expect(await ss.tick(syd('2026-12-23', 19))).toEqual([]); // nothing down yet: not sent, tried again tomorrow
    recordCheck(repo, cfg, myer, ok({ priceCents: 15000 }), 'schedule', syd('2026-12-24', 9), syd('2026-12-24', 9));
    recordCheck(repo, cfg, amazon, ok({ priceCents: 1800 }), 'schedule', syd('2026-12-24', 10), syd('2026-12-24', 10));
    expect(await ss.tick(syd('2026-12-24', 17, 59))).toEqual([]);
    const [a] = await ss.tick(syd('2026-12-24', 18));
    expect(a).toMatchObject({ kind: 'sale_start', title: 'Boxing Day sales have started', dedupeKey: 'sale_start:boxing-day:2026' });
    expect(a!.message).toBe([
      '2 of your listings are down since the sale began, biggest −25% at Myer.',
      'Kettle at Myer: $200 → $150 (−25%)',
      'Cable at Amazon AU: $20 → $18 (−10%)',
    ].join('\n'));
    recordCheck(repo, cfg, jb, ok({ priceCents: 30000 }), 'schedule', syd('2026-12-26'), syd('2026-12-26'));
    expect(await ss.tick(syd('2026-12-26', 19))).toEqual([]); // once per sale
    expect(sent).toHaveLength(1);
  });
});
