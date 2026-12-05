import { beforeEach, describe, expect, test } from 'vitest';
import { buildApp } from '../src/api.ts';
import { Scheduler } from '../src/scheduler.ts';
import { Alerter, type Alert } from '../src/alerts.ts';
import { Watchdog } from '../src/watchdog.ts';
import { recordCheck, recordObservation, type Observation } from '../src/record.ts';
import { priceStats } from '../src/stats.ts';
import { lastReadAt, type Repo } from '../src/repo.ts';
import { API_KEY, newItem, ok, silentLog, testConfig, testRepo } from './helpers.ts';

// Readings from your own browsing (phase 16): the extension reads a tracked
// page you have open and sends what it saw.
const cfg = testConfig();
const auth = { authorization: `Bearer ${API_KEY}` };
const MIN = 60_000;
// Real time, near now: the alert log's own times are real.
const T0 = Date.now() - 60 * MIN;
const at = (min: number) => new Date(T0 + min * MIN);

let repo: Repo;
let sent: Alert[];
let alerter: Alerter;
let app: ReturnType<typeof buildApp>;
let checks: string[];

beforeEach(() => {
  repo = testRepo();
  sent = [];
  checks = [];
  alerter = new Alerter(repo, cfg, async (a) => { sent.push(a); }, silentLog);
  const scheduler = new Scheduler(repo, cfg, async (url) => { checks.push(url); return ok({ priceCents: 12300 }); }, silentLog, (ev) => alerter.onCheck(ev).then(() => {}));
  app = buildApp({ cfg, repo, scheduler: () => scheduler, alerter: () => alerter });
});

const seen = (priceCents: number | null, stock: Observation['stock'] = 'in_stock'): Observation => ({ priceCents, wasPriceCents: null, stock });
/** A reading while browsing, with its alerts. */
async function browse(id: number, o: Observation, now: Date) {
  const r = recordObservation(repo, id, o, now);
  if ('skipped' in r) return r.skipped;
  return (await alerter.onCheck(r)).map((a) => a.kind);
}
async function check(id: number, priceCents: number, now: Date, stock: Observation['stock'] = 'in_stock') {
  return (await alerter.onCheck(recordCheck(repo, cfg, id, ok({ priceCents, stock }), 'schedule', now, now)!)).map((a) => a.kind);
}
const rows = (id: number) => repo.history(id).map((r) => [r.source, r.price_cents, r.stock]);

describe('readings while browsing', () => {
  test('a drop seen while browsing is alerted once: the next server check at that price is quiet', async () => {
    const id = repo.createItem(newItem(), at(-1)).id;
    expect(await check(id, 14900, at(0))).toEqual([]); // baseline
    expect(await browse(id, seen(12900), at(5))).toEqual(['big_drop']);
    expect(sent[0]!.message).toBe('$149 → $129 (−13%) at JB Hi-Fi\nSeen while you were on the page.');
    expect(await check(id, 12900, at(60))).toEqual([]); // nothing new to the server
    expect(await check(id, 11900, at(120))).toEqual(['drop']); // a further drop still alerts
    expect(rows(id)).toEqual([['server', 14900, 'in_stock'], ['browse', 12900, 'in_stock'], ['server', 11900, 'in_stock']]);
  });

  test('a server-seen drop isn\'t alerted again by a visit', async () => {
    const id = repo.createItem(newItem(), at(-1)).id;
    await check(id, 14900, at(0));
    expect(await check(id, 13900, at(60))).toEqual(['drop']);
    expect(await browse(id, seen(13900), at(70))).toEqual([]);
    expect(rows(id)).toHaveLength(2);
  });

  test('no check row and the schedule is left alone: the watchdog judges the server by its own checks', async () => {
    const id = repo.createItem(newItem(), at(-1)).id;
    await check(id, 14900, at(0));
    repo.db.prepare('UPDATE items SET fail_streak = 2, last_status = ? WHERE id = ?').run('timeout', id);
    const before = repo.item(id)!;
    await browse(id, seen(13900), at(5));
    const after = repo.item(id)!;
    expect(repo.checks(id)).toHaveLength(1);
    expect(after).toMatchObject({ next_check_at: before.next_check_at, fail_streak: 2, last_status: 'timeout', last_ok_at: before.last_ok_at, last_checked_at: before.last_checked_at });
    expect(after).toMatchObject({ price_cents: 13900, last_seen_at: at(5).toISOString() });
    expect(lastReadAt(after)).toBe(at(5).toISOString());
  });

  test('at most one reading per listing per 10 minutes; paused listings and pages without a price are skipped', async () => {
    const id = repo.createItem(newItem(), at(-1)).id;
    await check(id, 14900, at(0));
    expect(await browse(id, seen(14900), at(1))).toEqual([]);
    expect(await browse(id, seen(9900), at(10))).toBe('recent');
    expect(await browse(id, seen(14900), at(11.5))).toEqual([]);
    expect(await browse(id, seen(null), at(30))).toBe('no_price');
    // Out of stock with the price hidden is a reading (the price is kept).
    expect(await browse(id, seen(null, 'out_of_stock'), at(31))).toEqual([]);
    expect(repo.item(id)).toMatchObject({ price_cents: 14900, stock: 'out_of_stock' });
    expect(await browse(id, seen(14900), at(45))).toEqual(['back_in_stock']);
    repo.updateItem(id, { paused: 1 });
    expect(await browse(id, seen(9900), at(90))).toBe('paused');
    expect(rows(id)).toEqual([['server', 14900, 'in_stock'], ['browse', null, 'out_of_stock'], ['browse', 14900, 'in_stock']]);
  });

  test('the first reading of a listing the server hasn\'t checked yet is its baseline', async () => {
    const id = repo.createItem({ ...newItem(), seen: { priceCents: 15900, stock: 'in_stock' } }, at(-1)).id;
    expect(await browse(id, seen(12900), at(0))).toEqual([]);
    expect(repo.item(id)!.baseline_at).toBe(at(0).toISOString());
    expect(await check(id, 12900, at(1))).toEqual([]);
  });

  test('your browser and the server seeing different prices (a member price): no alert on every visit', async () => {
    const id = repo.createItem(newItem(), at(-1)).id;
    await check(id, 14900, at(0));
    expect(await browse(id, seen(12900), at(10))).toEqual(['big_drop']);
    expect(await check(id, 14900, at(60))).toEqual([]);
    expect(await browse(id, seen(12900), at(80))).toEqual([]); // alerted at $129 this week
    expect(await check(id, 14900, at(120))).toEqual([]);
    expect(await browse(id, seen(11900), at(140))).toEqual(['big_drop']); // lower than before: news
    expect(sent).toHaveLength(2);
    // The same for stock: in stock where you are, out of stock where the server looks.
    await check(id, 14900, at(180), 'out_of_stock');
    expect(await browse(id, seen(11900), at(200))).toEqual(['back_in_stock']);
    await check(id, 14900, at(240), 'out_of_stock');
    expect(await browse(id, seen(11900), at(260))).toEqual([]);
  });

  test('a target reached while browsing alerts once; the flip back and forth doesn\'t repeat it', async () => {
    const id = repo.createItem({ ...newItem(), targetPriceCents: 13000 }, at(-1)).id;
    await check(id, 14900, at(0));
    expect(await browse(id, seen(12900), at(10))).toEqual(['target']);
    expect(await check(id, 14900, at(60))).toEqual([]); // above the target again: re-armed
    expect(await browse(id, seen(12900), at(80))).toEqual([]);
  });

  test('price stats count readings while browsing (not the unconfirmed one from adding)', async () => {
    const id = repo.createItem({ ...newItem(), seen: { priceCents: 99, stock: 'in_stock' } }, at(-1)).id;
    await check(id, 14900, at(0));
    await browse(id, seen(12900), at(30));
    const s = priceStats(repo.history(id), lastReadAt(repo.item(id)!));
    expect(s).toMatchObject({ currentCents: 12900, since: at(0).toISOString() });
    expect(s.windows.find((w) => w.days === 'all')).toMatchObject({ lowCents: 12900, highCents: 14900 });
  });
});

describe('browse-only listings', () => {
  const kogan = { url: 'https://www.kogan.com/au/buy/kogan-50-4k-tv/', title: 'Kogan 50" 4K TV', priceCents: 39900, stock: 'in_stock' };

  test('a store that blocks the server is added browse-only, with what you saw as its baseline', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/items', headers: auth, payload: kogan });
    expect(r.statusCode).toBe(201);
    const it = r.json().item;
    expect(it).toMatchObject({ store: 'Kogan', domain: 'kogan.com', browseOnly: true, priceCents: 39900, stock: 'in_stock', lastSeenAt: expect.any(String) });
    expect(repo.history(it.id).map((h) => h.source)).toEqual(['browse']);
    // Never due for a server check, and "check now" says why.
    expect(repo.dueItems(new Date(Date.now() + 86_400_000).toISOString())).toEqual([]);
    const c = await app.inject({ method: 'POST', url: `/api/items/${it.id}/check`, headers: auth });
    expect(c.statusCode).toBe(409);
    expect(c.json().message).toMatch(/browse-only: it updates when you visit/);
    expect(checks).toEqual([]);
    // Other stores aren't, unless asked.
    expect((await app.inject({ method: 'POST', url: '/api/items', headers: auth, payload: { url: 'https://www.jbhifi.com.au/products/a', title: 'A' } })).json().item.browseOnly).toBe(false);
    expect((await app.inject({ method: 'POST', url: '/api/items', headers: auth, payload: { url: 'https://www.jbhifi.com.au/products/b', title: 'B', browseOnly: true } })).json().item.browseOnly).toBe(true);
  });

  test('a drop at a browse-only store is alerted from your visit', async () => {
    const it = (await app.inject({ method: 'POST', url: '/api/items', headers: auth, payload: kogan })).json().item;
    const r = await app.inject({ method: 'POST', url: `/api/items/${it.id}/observe`, headers: auth, payload: { url: 'https://www.kogan.com/au/buy/kogan-50-4k-tv/?utm_source=x', priceCents: 34900, wasPriceCents: 39900, stock: 'in_stock' } });
    // (Added "now": a visit straight after is within 10 minutes.)
    expect(r.json()).toMatchObject({ recorded: false, skipped: 'recent' });
    repo.db.prepare('UPDATE items SET last_seen_at = ? WHERE id = ?').run(new Date(Date.now() - 11 * MIN).toISOString(), it.id);
    const r2 = await app.inject({ method: 'POST', url: `/api/items/${it.id}/observe`, headers: auth, payload: { url: 'https://www.kogan.com/au/buy/kogan-50-4k-tv/', priceCents: 34900, wasPriceCents: 39900, stock: 'in_stock' } });
    expect(r2.statusCode).toBe(200);
    expect(r2.json()).toMatchObject({ recorded: true, changed: true, alerts: ['big_drop'], item: { priceCents: 34900, wasPriceCents: 39900 } });
    expect(sent[0]!.title).toBe('Big price drop: Kogan 50" 4K TV');
  });

  test('observe: only the listing\'s own site, its currency, a known listing', async () => {
    const it = (await app.inject({ method: 'POST', url: '/api/items', headers: auth, payload: kogan })).json().item;
    const obs = (id: number, body: object) => app.inject({ method: 'POST', url: `/api/items/${id}/observe`, headers: auth, payload: { url: kogan.url, priceCents: 100, stock: 'in_stock', ...body } });
    expect((await obs(it.id, { url: 'https://evil.example.com/kogan.com' })).statusCode).toBe(400);
    expect((await obs(it.id, { currency: 'USD' })).json().message).toMatch(/prices are in AUD/);
    expect((await obs(999, {})).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/items/${it.id}/observe`, payload: {} })).statusCode).toBe(401);
  });

  test('observe: a page showing a different barcode or model number is another product, not a reading', async () => {
    const it = (await app.inject({ method: 'POST', url: '/api/items', headers: auth, payload: { ...kogan, gtin: '09312345678907', mpn: 'KA50UHD' } })).json().item;
    repo.db.prepare('UPDATE items SET last_seen_at = ? WHERE id = ?').run(new Date(Date.now() - 11 * MIN).toISOString(), it.id);
    const obs = (body: object) => app.inject({ method: 'POST', url: `/api/items/${it.id}/observe`, headers: auth, payload: { url: kogan.url, priceCents: 9900, stock: 'in_stock', ...body } }).then((r) => r.json());
    expect(await obs({ gtin: '9312345678914' })).toMatchObject({ recorded: false, skipped: 'different_product' });
    expect(await obs({ mpn: 'KA65UHD' })).toMatchObject({ recorded: false, skipped: 'different_product' });
    expect(sent).toEqual([]);
    // The same codes written differently are the same product.
    expect(await obs({ gtin: '9312345678907', mpn: 'ka-50uhd' })).toMatchObject({ recorded: true, changed: true });
  });

  test('the watch list: what the extension needs to recognise tracked pages (paused ones left out)', async () => {
    const k = (await app.inject({ method: 'POST', url: '/api/items', headers: auth, payload: kogan })).json().item;
    const j = repo.createItem(newItem({ url: 'https://www.jbhifi.com.au/products/x' })).id;
    repo.createItem({ ...newItem({ url: 'https://www.jbhifi.com.au/products/paused' }) });
    repo.updateItem(repo.itemByUrl('https://www.jbhifi.com.au/products/paused')!.id, { paused: 1 });
    const w = (await app.inject({ url: '/api/items/watch', headers: auth })).json().items;
    expect(w).toEqual([
      { id: k.id, url: kogan.url, domain: 'kogan.com', store: 'Kogan', browseOnly: true, lastSeenAt: expect.any(String) },
      { id: j, url: 'https://www.jbhifi.com.au/products/x', domain: 'jbhifi.com.au', store: 'JB Hi-Fi', browseOnly: false, lastSeenAt: null },
    ]);
  });

  test('switching: browse-only clears the failure state; back to server checks is checked right away', async () => {
    const id = repo.createItem(newItem(), at(-1)).id;
    repo.db.prepare("UPDATE items SET fail_streak = 3, broken_alerted = 1, last_status = 'blocked', last_error = 'HTTP 403', next_check_at = ? WHERE id = ?").run(new Date(Date.now() + 3_600_000).toISOString(), id);
    const on = (await app.inject({ method: 'PATCH', url: `/api/items/${id}`, headers: auth, payload: { browseOnly: true } })).json().item;
    expect(on).toMatchObject({ browseOnly: true, failStreak: 0, lastStatus: null, lastError: null });
    const off = (await app.inject({ method: 'PATCH', url: `/api/items/${id}`, headers: auth, payload: { browseOnly: false } })).json().item;
    expect(off.browseOnly).toBe(false);
    expect(repo.dueItems(new Date().toISOString()).map((i) => i.id)).toEqual([id]);
  });

  test('add by URL on the server: a blocking store is explained without a browser load', async () => {
    const r = (await app.inject({ method: 'POST', url: '/api/extract', headers: auth, payload: { url: kogan.url } })).json();
    expect(r).toMatchObject({ status: 'blocked', browseOnly: true, store: 'Kogan' });
    expect(checks).toEqual([]);
  });

  test('the watchdog leaves browse-only listings out: never "stale", and they don\'t hold up recovery', async () => {
    const H = 3_600_000;
    for (const d of ['kogan.com', 'ebay.com.au', 'bigw.com.au']) repo.createItem({ ...newItem({ url: `https://www.${d}/p/1`, domain: d }), browseOnly: true }, new Date(Date.now() - 48 * H));
    const dog = new Watchdog(repo, cfg, () => ({ lastError: null, lastOkAt: null }), async (a) => { sent.push(a); }, silentLog, new Date(Date.now() - 48 * H));
    expect(dog.problems(new Date()).reasons).toEqual([]);
    // Unwell since an hour ago; checks now work at the one store the server checks.
    const jb = repo.createItem(newItem(), new Date(Date.now() - 48 * H)).id;
    const since = new Date(Date.now() - H).toISOString();
    repo.db.prepare("INSERT INTO settings (key, value) VALUES ('watchdog', ?)").run(JSON.stringify({ unwell: true, since, reasons: ['failing'], details: [], checkedAt: since }));
    recordCheck(repo, cfg, jb, ok({ priceCents: 100 }), 'schedule', new Date(), new Date());
    expect((await dog.evaluate(new Date())).unwell).toBe(false);
  });
});
