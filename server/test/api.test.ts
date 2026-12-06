import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { beforeEach, describe, expect, test } from 'vitest';
import type { CheckOutcome } from '../src/checker/types.ts';
import { buildApp, normaliseUrl } from '../src/api.ts';
import { Scheduler } from '../src/scheduler.ts';
import { recordCheck } from '../src/record.ts';
import { API_KEY, ok, silentLog, testConfig, testRepo } from './helpers.ts';
import type { Repo } from '../src/repo.ts';
import { Alerter, type Alert } from '../src/alerts.ts';

const cfg = testConfig();
let repo: Repo;
let app: ReturnType<typeof buildApp>;
let sent: Alert[];
let ntfyDown = false;
const auth = { authorization: `Bearer ${API_KEY}` };

beforeEach(() => {
  repo = testRepo();
  sent = []; ntfyDown = false;
  const alerter = new Alerter(repo, cfg, async (a) => { if (ntfyDown) throw new Error('ntfy HTTP 502'); sent.push(a); }, silentLog);
  const scheduler = new Scheduler(repo, cfg, async () => ok({ priceCents: 12300 }), silentLog, (ev) => alerter.onCheck(ev).then(() => {}));
  app = buildApp({ cfg: { ...cfg, DEBUG: '1' }, repo, scheduler: () => scheduler, alerter: () => alerter });
});

const add = (body: object) => app.inject({ method: 'POST', url: '/api/items', headers: auth, payload: body });
const jb = { url: 'https://www.jbhifi.com.au/products/google-tv-streamer-4k?utm_source=x#reviews', title: 'Google TV Streamer 4K', priceCents: 15900, stock: 'in_stock', gtin: '810037291247' };

describe('auth', () => {
  test('health is open, everything else needs the key', async () => {
    expect((await app.inject('/api/health')).statusCode).toBe(200);
    expect((await app.inject('/api/items')).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/items', headers: { authorization: 'Bearer wrong' } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/items', headers: auth })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/items', headers: { 'x-api-key': API_KEY } })).statusCode).toBe(200);
  });
});

describe('items', () => {
  test('a title added as the page gave it is the page’s (checks keep it current) until you rename it', async () => {
    const asRead = (await add({ ...jb, url: 'https://www.jbhifi.com.au/products/a', readTitle: jb.title })).json().item;
    expect(repo.item(asRead.id)!.title_edited).toBe(0);
    const typed = (await add({ ...jb, url: 'https://www.jbhifi.com.au/products/b', readTitle: 'Something else' })).json().item;
    expect(repo.item(typed.id)!.title_edited).toBe(1);
    await app.inject({ method: 'PATCH', url: `/api/items/${asRead.id}`, headers: auth, payload: { title: asRead.title } });
    expect(repo.item(asRead.id)!.title_edited).toBe(0); // re-saving the same title isn't an edit
    await app.inject({ method: 'PATCH', url: `/api/items/${asRead.id}`, headers: auth, payload: { title: 'Lounge streamer' } });
    expect(repo.item(asRead.id)!.title_edited).toBe(1);
  });

  test('add, list, get, update, delete', async () => {
    const res = await add(jb);
    expect(res.statusCode).toBe(201);
    const item = res.json().item;
    expect(item).toMatchObject({
      url: 'https://www.jbhifi.com.au/products/google-tv-streamer-4k', store: 'JB Hi-Fi', domain: 'jbhifi.com.au',
      title: 'Google TV Streamer 4K', gtin: '810037291247', priceCents: null, stock: 'unknown',
      settings: { alertAnyDrop: true, dropThresholdPct: 10, customThreshold: false, alertBackInStock: true, targetPriceCents: null },
    });
    expect((await app.inject({ url: '/api/items', headers: auth })).json().items).toHaveLength(1);

    const patched = await app.inject({ method: 'PATCH', url: `/api/items/${item.id}`, headers: auth, payload: { settings: { dropThresholdPct: 25, alertAnyDrop: false } } });
    expect(patched.json().item.settings).toEqual({ alertAnyDrop: false, dropThresholdPct: 25, customThreshold: true, alertBackInStock: true, targetPriceCents: null });
    const reset = await app.inject({ method: 'PATCH', url: `/api/items/${item.id}`, headers: auth, payload: { settings: { dropThresholdPct: null } } });
    expect(reset.json().item.settings).toMatchObject({ dropThresholdPct: 10, customThreshold: false });
    // Added without the page's title: the title is yours. Renaming keeps it yours.
    expect(repo.item(item.id)!.title_edited).toBe(1);

    expect((await app.inject({ method: 'DELETE', url: `/api/items/${item.id}`, headers: auth })).statusCode).toBe(204);
    expect((await app.inject({ url: `/api/items/${item.id}`, headers: auth })).statusCode).toBe(404);
    expect(repo.groups()).toHaveLength(0); // its group went with it
  });

  test('target price: set on add, change (alerts at once if already under), clear, validation', async () => {
    const item = (await add({ ...jb, settings: { targetPriceCents: 12000 } })).json().item;
    expect(item.settings.targetPriceCents).toBe(12000);
    const patch = (settings: object) => app.inject({ method: 'PATCH', url: `/api/items/${item.id}`, headers: auth, payload: { settings } });
    // Server checks it at $123: above the $120 target, no alert.
    recordCheck(repo, cfg, item.id, ok({ priceCents: 12300 }), 'schedule', new Date());
    expect(sent).toEqual([]);
    // Raising the target to $130 puts the current price under it: alert now.
    expect((await patch({ targetPriceCents: 13000 })).json().item.settings.targetPriceCents).toBe(13000);
    expect(sent.map((a) => [a.kind, a.message])).toEqual([['target', '$123 at JB Hi-Fi (your target: $130)']]);
    expect(repo.item(item.id)!.target_alerted).toBe(1);
    // Changing another setting, or saving the same target again, doesn't re-send.
    await patch({ alertAnyDrop: false });
    await patch({ targetPriceCents: 13000, alertAnyDrop: true });
    expect(sent).toHaveLength(1);
    expect(repo.item(item.id)!.target_alerted).toBe(1);
    // Clearing it.
    expect((await patch({ targetPriceCents: null })).json().item.settings.targetPriceCents).toBeNull();
    expect(repo.item(item.id)!.target_alerted).toBe(0);
    expect((await patch({ targetPriceCents: 0 })).statusCode).toBe(400);
    expect((await patch({ targetPriceCents: 12.5 })).statusCode).toBe(400);
  });

  test('stats only when asked: ?stats=1 / true, not 0 / false', async () => {
    await add(jb);
    const get = async (q: string) => (await app.inject({ url: `/api/items${q}`, headers: auth })).json().items[0];
    expect(await get('?stats=1')).toHaveProperty('stats.windows');
    expect(await get('?stats=true')).toHaveProperty('stats');
    expect(await get('?stats=0')).not.toHaveProperty('stats');
    expect(await get('?stats=false')).not.toHaveProperty('stats');
    expect(await get('')).not.toHaveProperty('stats');
  });

  test('adding the same page twice is a 409 with the existing item', async () => {
    await add(jb);
    const again = await add({ ...jb, url: 'https://www.jbhifi.com.au/products/google-tv-streamer-4k' });
    expect(again.statusCode).toBe(409);
    expect(again.json().item.title).toBe('Google TV Streamer 4K');
  });

  test('validation errors are 400 with a readable message', async () => {
    const r = await add({ url: 'not a url', title: '' });
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/url/);
    expect((await add({ ...jb, url: 'ftp://x.com/a' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: '/api/items/1', headers: auth, payload: {} })).statusCode).toBe(404);
  });

  test('check now runs the checker and returns the updated item', async () => {
    const { item } = (await add(jb)).json();
    const r = await app.inject({ method: 'POST', url: `/api/items/${item.id}/check`, headers: auth });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ item: { priceCents: 12300, stock: 'in_stock', lastStatus: 'ok' }, check: { status: 'ok', httpStatus: 200 } });
    const checks = (await app.inject({ url: `/api/items/${item.id}/checks`, headers: auth })).json().checks;
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ status: 'ok', trigger: 'manual', price_cents: 12300 });
  });

  test('history with a range includes the last point before it', async () => {
    const { item } = (await add(jb)).json();
    const d = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000);
    recordCheck(repo, cfg, item.id, ok({ priceCents: 20000 }), 'added', d(90), d(90));
    recordCheck(repo, cfg, item.id, ok({ priceCents: 18000 }), 'schedule', d(40), d(40));
    recordCheck(repo, cfg, item.id, ok({ priceCents: 15000 }), 'schedule', d(5), d(5));
    const h30 = (await app.inject({ url: `/api/items/${item.id}/history?days=30`, headers: auth })).json();
    // (the extension's observation is timestamped now, after the backdated server checks)
    expect(h30.points.map((p: any) => p.priceCents)).toEqual([18000, 15000, 15900]);
    const all = (await app.inject({ url: `/api/items/${item.id}/history?days=all`, headers: auth })).json();
    expect(all.points.map((p: any) => [p.source, p.priceCents])).toEqual([['server', 20000], ['server', 18000], ['server', 15000], ['extension', 15900]]);
    expect((await app.inject({ url: `/api/items/${item.id}/history?days=abc`, headers: auth })).statusCode).toBe(400);
    recordCheck(repo, cfg, item.id, ok({ priceCents: 15000, stock: 'out_of_stock' }), 'schedule', d(1), d(1));
    const listed = (await app.inject({ url: '/api/items?spark=30', headers: auth })).json().items[0];
    expect(listed.spark.map((p: any) => p[1])).toEqual([18000, 15000, null]); // server points only; out of stock = null
    expect((await app.inject({ url: '/api/items', headers: auth })).json().items[0].spark).toBeUndefined();
  });
});

describe('groups', () => {
  test('every item gets a group; merge and split; cheapest prefers in-stock listings', async () => {
    const a = (await add(jb)).json().item;
    const b = (await add({ url: 'https://www.thegoodguys.com.au/google-tv-streamer-4k-ga05', title: 'Google TV Streamer' })).json().item;
    expect(a.groupId).not.toBe(b.groupId);
    recordCheck(repo, cfg, a.id, ok({ priceCents: 15900 }), 'added', new Date(), new Date());
    recordCheck(repo, cfg, b.id, ok({ priceCents: 14900, stock: 'out_of_stock' }), 'added', new Date(), new Date());

    const merged = await app.inject({ method: 'POST', url: `/api/groups/${a.groupId}/merge`, headers: auth, payload: { fromGroupId: b.groupId } });
    expect(merged.statusCode).toBe(200);
    expect(merged.json().group.items.map((i: any) => i.store)).toEqual(['JB Hi-Fi', 'The Good Guys']);
    expect(merged.json().group.cheapestItemId).toBe(a.id); // the cheaper one is out of stock
    expect(merged.json().group.gtin).toBe('810037291247');
    expect((await app.inject({ url: `/api/groups/${b.groupId}`, headers: auth })).statusCode).toBe(404);

    const hist = (await app.inject({ url: `/api/groups/${a.groupId}/history?days=all`, headers: auth })).json();
    expect(hist.series.map((s: any) => s.store)).toEqual(['JB Hi-Fi', 'The Good Guys']);

    const split = await app.inject({ method: 'POST', url: `/api/items/${b.id}/split`, headers: auth });
    expect(split.json().group.items.map((i: any) => i.id)).toEqual([b.id]);
    expect((await app.inject({ url: '/api/groups', headers: auth })).json().groups).toHaveLength(2);

    const renamed = await app.inject({ method: 'PATCH', url: `/api/groups/${a.groupId}`, headers: auth, payload: { name: 'Streamer' } });
    expect(renamed.json().group.name).toBe('Streamer');
  });

  test('moving an item into another group removes the emptied group', async () => {
    const a = (await add(jb)).json().item;
    const b = (await add({ url: 'https://www.officeworks.com.au/shop/officeworks/p/x', title: 'X' })).json().item;
    await app.inject({ method: 'PATCH', url: `/api/items/${b.id}`, headers: auth, payload: { groupId: a.groupId } });
    expect(repo.groups().map((g) => g.id)).toEqual([a.groupId]);
  });
});

test('normaliseUrl drops tracking parameters and shortens Amazon URLs', () => {
  expect(normaliseUrl('https://www.amazon.com.au/LISEN-Charging/dp/B0DPKLYCLK/ref=sr_1_5?dib=abc&keywords=usb&qid=1')).toBe('https://www.amazon.com.au/dp/B0DPKLYCLK');
  expect(normaliseUrl('https://www.jbhifi.com.au/products/x?variant=123&utm_source=a#top')).toBe('https://www.jbhifi.com.au/products/x?variant=123');
});

describe('alerts API', () => {
  test('test notification, alert log, and a 502 when ntfy fails', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/alerts/test', headers: auth })).json()).toEqual({ ok: true, topic: 'pricewatch' });
    expect(sent.map((a) => a.kind)).toEqual(['test']);
    ntfyDown = true;
    const r = await app.inject({ method: 'POST', url: '/api/alerts/test', headers: auth });
    expect(r.statusCode).toBe(502);
    expect(r.json().message).toMatch(/502/);
    const log = (await app.inject({ url: '/api/alerts', headers: auth })).json().alerts;
    expect(log.map((a: any) => a.delivered)).toEqual([false, true]);
  });

  test('debug/simulate fires the alert rules (and only exists with DEBUG=1)', async () => {
    const { item } = (await add(jb)).json();
    const sim = (body: object) => app.inject({ method: 'POST', url: '/api/debug/simulate', headers: auth, payload: { itemId: item.id, ...body } }).then((r) => r.json());
    expect((await sim({ priceCents: 20000 })).baseline).toBe(true);
    expect((await sim({ priceCents: 19000 })).alerts.map((a: any) => a.kind)).toEqual(['drop']);
    expect((await sim({ priceCents: 15000 })).alerts.map((a: any) => [a.kind, a.priority])).toEqual([['big_drop', 'high']]);
    expect((await sim({ stock: 'out_of_stock', priceCents: null })).alerts).toEqual([]);
    expect((await sim({ stock: 'in_stock' })).alerts.map((a: any) => a.kind)).toEqual(['back_in_stock']);
    const off = buildApp({ cfg, repo, scheduler: () => undefined as any, alerter: () => undefined as any });
    expect((await off.inject({ method: 'POST', url: '/api/debug/simulate', headers: auth, payload: {} })).statusCode).toBe(404);
  });
});

describe('group suggestions', () => {
  test('suggest by GTIN, then title; joining a group fills its identifiers', async () => {
    const a = (await add({ ...jb, gtin: undefined, mpn: 'GA05662-AU' })).json().item;
    const r1 = await app.inject({ method: 'POST', url: '/api/groups/suggest', headers: auth, payload: { title: 'Google TV Streamer 4K (Porcelain)', url: 'https://www.thegoodguys.com.au/gts' } });
    expect(r1.json().suggestions).toMatchObject([{ groupId: a.groupId, reason: 'title', group: { name: 'Google TV Streamer 4K', items: [{ id: a.id }] } }]);
    const b = (await add({ url: 'https://www.thegoodguys.com.au/gts', title: 'Google TV Streamer 4K (Porcelain)', gtin: '0810037291247', groupId: a.groupId })).json().item;
    expect(b.groupId).toBe(a.groupId);
    const g = (await app.inject({ url: `/api/groups/${a.groupId}`, headers: auth })).json().group;
    expect(g).toMatchObject({ gtin: '0810037291247', mpn: 'GA05662-AU' });
    const r2 = await app.inject({ method: 'POST', url: '/api/groups/suggest', headers: auth, payload: { title: 'Something else entirely', gtin: '810037291247' } });
    expect(r2.json().suggestions[0]).toMatchObject({ groupId: a.groupId, reason: 'gtin' });
    // The listing's own URL is ignored, so re-checking an existing listing doesn't suggest its own group.
    const r3 = await app.inject({ method: 'POST', url: '/api/groups/suggest', headers: auth, payload: { title: 'Google TV Streamer 4K', url: jb.url } });
    expect(r3.json().suggestions.map((s: any) => s.groupId)).toEqual([a.groupId]); // b still matches
  });
});


describe('POST /api/extract (dashboard "add by URL")', () => {
  const pages: Record<string, CheckOutcome> = {
    'https://www.jbhifi.com.au/products/new-thing': { status: 'ok', httpStatus: 200, durationMs: 5, result: { ok: true, extractor: 'jbhifi', store: 'JB Hi-Fi', version: '2', sources: {}, product: { title: 'New Thing', priceCents: 9900, stock: 'in_stock', canonicalUrl: 'https://www.jbhifi.com.au/products/new-thing', gtin: '123' } } },
    'https://www.jbhifi.com.au/products/alias': { status: 'ok', httpStatus: 200, durationMs: 5, result: { ok: true, extractor: 'jbhifi', store: 'JB Hi-Fi', version: '2', sources: {}, product: { title: 'Thing', priceCents: 9900, stock: 'in_stock', canonicalUrl: 'https://www.jbhifi.com.au/products/google-tv-streamer-4k' } } },
    'https://www.blocky.example.com.au/x.html': { status: 'blocked', httpStatus: 403, durationMs: 5, error: 'blocked (HTTP 403: )' },
  };
  let seen: string[];
  const build = () => {
    seen = [];
    const s = new Scheduler(repo, cfg, async (u) => { seen.push(u); return pages[u] ?? { status: 'nav_error', durationMs: 1, error: 'no such page' }; }, silentLog);
    return buildApp({ cfg, repo, scheduler: () => s, alerter: () => new Alerter(repo, cfg, async () => {}, silentLog) });
  };
  const extract = (a: ReturnType<typeof buildApp>, url: string) => a.inject({ method: 'POST', url: '/api/extract', headers: auth, payload: { url } });

  test('reads a page on the server and returns what it found; nothing is saved', async () => {
    const a = build();
    const r = (await extract(a, 'https://www.jbhifi.com.au/products/new-thing?utm_source=x')).json();
    expect(seen).toEqual(['https://www.jbhifi.com.au/products/new-thing']); // tracking params dropped first
    expect(r).toMatchObject({ url: 'https://www.jbhifi.com.au/products/new-thing', status: 'ok', existing: null, store: 'JB Hi-Fi', product: { title: 'New Thing', priceCents: 9900, gtin: '123' } });
    expect(repo.items()).toHaveLength(0);
  });

  test('already tracked: by URL without loading the page, or by the page\'s canonical URL', async () => {
    await add(jb);
    const a = build();
    const same = (await extract(a, 'https://www.jbhifi.com.au/products/google-tv-streamer-4k#x')).json();
    expect(same.existing.title).toBe('Google TV Streamer 4K');
    expect(seen).toEqual([]);
    expect((await extract(a, 'https://www.jbhifi.com.au/products/alias')).json().existing.title).toBe('Google TV Streamer 4K');
  });

  test('failures come back as a status, not an HTTP error', async () => {
    const a = build();
    expect((await extract(a, 'https://www.blocky.example.com.au/x.html')).json()).toMatchObject({ status: 'blocked', httpStatus: 403, product: null });
    expect((await extract(a, 'ftp://example.com/x')).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: '/api/extract', payload: { url: 'https://x.com' } })).statusCode).toBe(401);
  });
});

describe('web dashboard files', () => {
  test('served at / with a strict CSP when web/dist exists; the API still needs the key', async () => {
    const dir = mkdtempSync(`${tmpdir()}/pw-web-`);
    writeFileSync(`${dir}/index.html`, '<!doctype html><title>pricewatch</title>');
    const a = buildApp({ cfg: testConfig({ WEB_DIR: dir }), repo, scheduler: () => ({}) as Scheduler, alerter: () => ({}) as Alerter });
    const page = await a.inject('/');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<title>pricewatch</title>');
    expect(page.headers['content-security-policy']).toContain("script-src 'self'");
    expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    expect((await a.inject('/../package.json')).statusCode).toBe(404);
    expect((await a.inject('/api/items')).statusCode).toBe(401);
    // No dashboard built: / is simply not found.
    const none = buildApp({ cfg: testConfig({ WEB_DIR: `${dir}/nope` }), repo, scheduler: () => ({}) as Scheduler, alerter: () => ({}) as Alerter });
    expect((await none.inject('/')).statusCode).toBe(404);
  });
});

describe('find at other stores', () => {
  test('choices, start (202), poll, track, cancel; 503 without a finder', async () => {
    const { Finder } = await import('../src/finder.ts');
    const { Scheduler: S } = await import('../src/scheduler.ts');
    const fcfg = { ...cfg, DOMAIN_GAP_SECONDS: 0 };
    const alerter = new Alerter(repo, fcfg, async (a) => { sent.push(a); }, silentLog);
    const sched = new S(repo, fcfg, async () => ok({}), silentLog);
    const url = 'https://www.officeworks.com.au/shop/officeworks/p/google-tv-streamer-4k-porcelain-gotvs4kp';
    const finder = new Finder({
      repo, cfg: fcfg, log: silentLog, pollMs: 2, alerter: () => alerter, acquire: (d) => sched.tryAcquire(d),
      search: async (u) => ({ status: 'ok', durationMs: 1, outcome: { ok: true, extractor: 'x', store: 'x', landedOnProduct: false, results: u.includes('officeworks') ? [{ url, title: 'Google TV Streamer 4K Porcelain', priceCents: 14900 }] : [] } }),
      check: async () => ok({ title: 'Google TV Streamer 4K Porcelain', priceCents: 14900, gtin: '810037291247', canonicalUrl: url }),
    });
    const fapp = buildApp({ cfg, repo, scheduler: () => sched, alerter: () => alerter, finder: () => finder });
    const item = (await fapp.inject({ method: 'POST', url: '/api/items', headers: auth, payload: jb })).json().item;
    const g = item.groupId;

    expect((await app.inject({ url: `/api/groups/${g}/find`, headers: auth })).statusCode).toBe(503);
    const choices = (await fapp.inject({ url: `/api/groups/${g}/find`, headers: auth })).json();
    expect(choices.last).toBeNull();
    expect(choices.timing).toEqual({ loadSeconds: 20, gapSeconds: 0, concurrency: 1 });
    // The Streamer has a barcode, no model number: JB takes barcodes (2 queries + 2 opens), Scorptec doesn't.
    const stores = choices.sections.flatMap((s: any) => s.stores);
    expect(stores.find((s: any) => s.id === 'jbhifi')).toEqual({ id: 'jbhifi', name: 'JB Hi-Fi', inGroup: true, checked: false, loads: 4 });
    expect(stores.find((s: any) => s.id === 'scorptec').loads).toBe(3);

    expect((await fapp.inject({ method: 'POST', url: `/api/groups/${g}/find`, headers: auth, payload: { stores: [] } })).statusCode).toBe(400);
    expect((await fapp.inject({ method: 'POST', url: `/api/groups/${g}/find`, headers: auth, payload: { stores: ['mwave'] } })).statusCode).toBe(400);
    expect((await fapp.inject({ method: 'POST', url: '/api/groups/999/find', headers: auth, payload: { stores: ['officeworks'] } })).statusCode).toBe(404);
    const started = await fapp.inject({ method: 'POST', url: `/api/groups/${g}/find`, headers: auth, payload: { stores: ['officeworks', 'goodguys'] } });
    expect(started.statusCode).toBe(202);
    const id = started.json().find.id;
    expect(started.json().find.etaSeconds).toBeGreaterThan(0);
    await finder.idle();
    const f = (await fapp.inject({ url: `/api/finds/${id}`, headers: auth })).json().find;
    expect(f).toMatchObject({ groupId: g, groupName: 'Google TV Streamer 4K', status: 'done', progress: { done: 2, total: 2 } });
    expect(f.results).toEqual([expect.objectContaining({ store: 'Officeworks', match: 'strong', reason: 'gtin', priceCents: 14900, trackedItemId: null })]);
    expect((await fapp.inject({ url: '/api/groups', headers: auth })).json().groups[0].lastFind).toMatchObject({ id, status: 'done', found: 1 });

    const t = await fapp.inject({ method: 'POST', url: `/api/finds/${id}/track`, headers: auth, payload: { resultIds: [f.results[0].id] } });
    expect(t.statusCode).toBe(200);
    expect(t.json()).toMatchObject({ skipped: 0, added: [{ store: 'Officeworks', groupId: g, url }], group: { id: g } });
    expect(t.json().group.items).toHaveLength(2);
    expect(t.json().find.results[0].trackedHere).toBe(true);

    expect((await fapp.inject({ method: 'POST', url: `/api/finds/${id}/cancel`, headers: auth })).json().find.status).toBe('done'); // too late: no change
    expect((await fapp.inject({ url: '/api/finds/999', headers: auth })).statusCode).toBe(404);
    expect((await fapp.inject({ method: 'POST', url: '/api/finds/999/track', headers: auth, payload: { resultIds: [1] } })).statusCode).toBe(404);

    // Deleting the product (all its stores) takes the find with it: no foreign-key error.
    for (const it of t.json().group.items) expect((await fapp.inject({ method: 'DELETE', url: `/api/items/${it.id}`, headers: auth })).statusCode).toBe(204);
    expect((await fapp.inject({ url: `/api/finds/${id}`, headers: auth })).statusCode).toBe(404);
  });

  test('merging away a product that has a find works', async () => {
    const { Finder } = await import('../src/finder.ts');
    const a = (await add(jb)).json().item;
    const b = (await add({ ...jb, url: 'https://www.officeworks.com.au/shop/officeworks/p/x', title: 'Streamer' })).json().item;
    const finder = new Finder({ repo, cfg, log: silentLog, pollMs: 2, alerter: () => { throw new Error('no'); }, acquire: () => null, search: async () => { throw new Error('no'); }, check: async () => ok({}) });
    const runId = finder.start(b.groupId, ['amazon-au']);
    finder.cancel(runId);
    await finder.idle();
    const r = await app.inject({ method: 'POST', url: `/api/groups/${a.groupId}/merge`, headers: auth, payload: { fromGroupId: b.groupId } });
    expect(r.statusCode).toBe(200);
    expect(finder.get(runId)).toBeUndefined();
  });
});

describe('health and backups on the API', () => {
  test('/api/status carries the watchdog state and backup status; POST /api/backups backs up now', async () => {
    const { Watchdog } = await import('../src/watchdog.ts');
    const { Backups } = await import('../src/backups.ts');
    const { mkdtempSync, readdirSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { openDb } = await import('../src/db.ts');
    const { Repo } = await import('../src/repo.ts');
    const fileRepo = new Repo(openDb(join(mkdtempSync(join(tmpdir(), 'pw-db-')), 'p.db')));
    const dir = mkdtempSync(join(tmpdir(), 'pw-b-'));
    const bcfg = { ...cfg, BACKUP_DIR: dir };
    const wd = new Watchdog(fileRepo, bcfg, () => ({ lastError: null, lastOkAt: null }), async () => {}, silentLog);
    const bk = new Backups(fileRepo, bcfg, async () => {}, silentLog);
    const sched = new Scheduler(fileRepo, bcfg, async () => ok({}), silentLog);
    const a = buildApp({ cfg: bcfg, repo: fileRepo, scheduler: () => sched, alerter: () => new Alerter(fileRepo, bcfg, async () => {}, silentLog), watchdog: () => wd, backups: () => bk });
    const st = (await a.inject({ url: '/api/status', headers: auth })).json();
    expect(st.health).toEqual({ unwell: false, since: null, reasons: [], details: [], checkedAt: null });
    expect(st.backup).toMatchObject({ enabled: true, keep: 14, last: null, error: null, nextAt: expect.any(String) });
    const r = await a.inject({ method: 'POST', url: '/api/backups', headers: auth });
    expect(r.statusCode).toBe(200);
    expect(r.json().backup.file).toMatch(/^pricewatch-auto-\d{8}-\d{6}\.db$/);
    expect(readdirSync(dir)).toEqual([r.json().backup.file]);
    expect((await a.inject({ url: '/api/status', headers: auth })).json().backup.last.file).toBe(r.json().backup.file);
    // Without them (older setups, other tests): null, and 503 to back up.
    expect((await app.inject({ url: '/api/status', headers: auth })).json()).toMatchObject({ health: null, backup: null });
    expect((await app.inject({ method: 'POST', url: '/api/backups', headers: auth })).statusCode).toBe(503);
  });
});

describe('price-match hints', () => {
  test('policies are listed with their source and date; a product lists its hints', async () => {
    const pol = (await app.inject({ url: '/api/price-match', headers: auth })).json();
    expect(pol.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(pol.policies.find((p: any) => p.store === 'Officeworks')).toMatchObject({ kind: 'beat', pct: 5, source: expect.stringMatching(/^https:\/\/www\.officeworks\.com\.au\//) });
    expect((await app.inject('/api/price-match')).statusCode).toBe(401);

    const ow = repo.createItem({ url: 'https://www.officeworks.com.au/shop/x', store: 'Officeworks', domain: 'officeworks.com.au', title: 'Google TV Streamer 4K', gtin: '810037291247' });
    const j = repo.createItem({ url: 'https://www.jbhifi.com.au/products/x', store: 'JB Hi-Fi', domain: 'jbhifi.com.au', title: 'Google TV Streamer 4K', gtin: '810037291247', groupId: ow.group_id });
    const now = new Date();
    recordCheck(repo, cfg, ow.id, ok({ priceCents: 15900 }), 'schedule', now, now);
    recordCheck(repo, cfg, j.id, ok({ priceCents: 14900 }), 'schedule', now, now);
    const g = (await app.inject({ url: `/api/groups/${ow.group_id}`, headers: auth })).json().group;
    expect(g.priceMatch).toHaveLength(1);
    expect(g.priceMatch[0]).toMatchObject({ matcherItemId: ow.id, competitorItemId: j.id, resultCents: 14155, text: 'JB Hi-Fi has it for $149: Officeworks beats that by 5%, about $141.55' });
  });
});

describe('automatic re-search settings', () => {
  test('a product says when it is next searched; opting out clears it; renaming leaves it alone', async () => {
    const it = repo.createItem({ url: 'https://www.jbhifi.com.au/products/y', store: 'JB Hi-Fi', domain: 'jbhifi.com.au', title: 'Thing' });
    repo.db.prepare("UPDATE groups SET created_at = '2026-11-01T00:00:00.000Z' WHERE id = ?").run(it.group_id);
    const get = async () => (await app.inject({ url: `/api/groups/${it.group_id}`, headers: auth })).json().group;
    expect(await get()).toMatchObject({ autoFind: true, autoFindAt: '2026-12-01T00:00:00.000Z' });
    const patch = (payload: object) => app.inject({ method: 'PATCH', url: `/api/groups/${it.group_id}`, headers: auth, payload });
    expect((await patch({ autoFind: false })).json().group).toMatchObject({ autoFind: false, autoFindAt: null });
    expect((await patch({ name: 'Renamed' })).json().group).toMatchObject({ name: 'Renamed', autoFind: false });
    expect((await patch({ autoFind: 'yes' })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/status', headers: auth })).json().config.findEveryDays).toBe(30);
  });
});

describe('wrong-product warnings', () => {
  const xm6 = (store: string, slug: string, gtin: string | null, priceCents: number, title = 'Sony WH-1000XM6 Headphones Black') =>
    ({ url: `https://www.${store}/p/${slug}`, title, priceCents, stock: 'in_stock', gtin });

  test('a WH-1000XM5 page in the XM6 product: flagged, not "cheapest", and "It’s the same product" clears it', async () => {
    const a = (await add(xm6('jbhifi.com.au', 'xm6', '4548736162624', 54900))).json().item;
    const b = (await add({ ...xm6('officeworks.com.au', 'xm6', '4548736162624', 52900), groupId: a.groupId })).json().item;
    const m = (await add({ ...xm6('myer.com.au', 'xm5', null, 39900, 'WH-1000XM5 Premium Noise Cancelling Wireless Over-Ear Headphones'), groupId: a.groupId })).json().item;
    for (const [it, c] of [[a, 54900], [b, 52900], [m, 39900]] as const) recordCheck(repo, cfg, it.id, ok({ priceCents: c }), 'schedule', new Date(), new Date());

    let g = (await app.inject({ url: `/api/groups/${a.groupId}`, headers: auth })).json().group;
    expect(g.flagged).toBe(1);
    expect(g.items.find((i: { id: number }) => i.id === m.id).identity).toEqual({ flagged: true, reason: 'WH-1000XM5 here, WH-1000XM6 on the others', with: [a.id, b.id], ok: false });
    expect(g.items.find((i: { id: number }) => i.id === a.id).identity.flagged).toBe(false);
    expect(g.cheapestItemId).toBe(b.id); // the $399 XM5 doesn't count
    // The single listing and the list carry it too.
    expect((await app.inject({ url: `/api/items/${m.id}`, headers: auth })).json().item.identity.flagged).toBe(true);
    expect((await app.inject({ url: '/api/items', headers: auth })).json().items.find((i: { id: number }) => i.id === m.id).identity.flagged).toBe(true);

    const res = await app.inject({ method: 'PATCH', url: `/api/items/${m.id}`, headers: auth, payload: { identityOk: true } });
    expect(res.json().item.identity).toMatchObject({ flagged: false, ok: true });
    g = (await app.inject({ url: `/api/groups/${a.groupId}`, headers: auth })).json().group;
    expect([g.flagged, g.cheapestItemId]).toEqual([0, m.id]);
    // Undo.
    await app.inject({ method: 'PATCH', url: `/api/items/${m.id}`, headers: auth, payload: { identityOk: false } });
    expect((await app.inject({ url: `/api/groups/${a.groupId}`, headers: auth })).json().group.flagged).toBe(1);
  });

  test('suggestions warn before an XM5 page joins the XM6 product', async () => {
    await add(xm6('jbhifi.com.au', 'xm6', '4548736162624', 54900));
    const s = (await app.inject({ method: 'POST', url: '/api/groups/suggest', headers: auth, payload: { title: 'Sony WH-1000XM5 Headphones Black', url: 'https://www.myer.com.au/p/xm5' } })).json().suggestions;
    expect(s.map((x: { conflict: string | null }) => x.conflict)).toEqual(['WH-1000XM5 here, WH-1000XM6 on JB Hi-Fi']);
  });
});

describe('I bought this', () => {
  test('records the current price and today by default; the listing shows the window; future days refused; removable', async () => {
    const it = (await add({ url: 'https://www.officeworks.com.au/shop/officeworks/p/bought-1', title: 'Bought Thing', priceCents: 41800, stock: 'in_stock' })).json().item;
    recordCheck(repo, cfg, it.id, ok({ priceCents: 41800 }), 'schedule', new Date(), new Date());
    const res = await app.inject({ method: 'POST', url: `/api/items/${it.id}/purchases`, headers: auth, payload: {} });
    expect(res.statusCode).toBe(201);
    const p = res.json().item.purchase;
    expect(p).toMatchObject({ priceCents: 41800, kind: 'days', returnsOpen: true, watching: true, source: 'https://www.officeworks.com.au/information/policies/return-policy' });
    expect(p.short).toMatch(/^returns until \d+ \w{3}/);
    expect(p.line).toMatch(/^Officeworks takes change-of-mind returns for 30 days \(until /);
    const bad = await app.inject({ method: 'POST', url: `/api/items/${it.id}/purchases`, headers: auth, payload: { boughtOn: '2999-01-01' } });
    expect([bad.statusCode, bad.json().message]).toEqual([400, 'the day you bought it can’t be in the future']);
    // An older purchase with a price: the latest stays the one shown.
    await app.inject({ method: 'POST', url: `/api/items/${it.id}/purchases`, headers: auth, payload: { priceCents: 39900, boughtOn: '2026-01-05' } });
    expect((await app.inject({ url: `/api/items/${it.id}`, headers: auth })).json().item.purchase.id).toBe(p.id);
    expect((await app.inject({ method: 'DELETE', url: `/api/purchases/${p.id}`, headers: auth })).json().item.purchase).toMatchObject({ priceCents: 39900, watching: false });
  });

  test('the policies are on /api/price-match', async () => {
    const r = (await app.inject({ url: '/api/price-match', headers: auth })).json().afterPurchase;
    expect(r.policies.find((x: { store: string }) => x.store === 'Target').changeOfMind.days).toBe(60);
    expect([r.noLimitWatchDays, r.notFoundWatchDays]).toEqual([90, 30]);
  });
});

describe('location setting', () => {
  test('saved privately, validated without echoing the value, cleared with null', async () => {
    const put = (payload: unknown) => app.inject({ method: 'PUT', url: '/api/settings/location', headers: { ...auth, 'content-type': 'application/json' }, payload: JSON.stringify(payload) });
    expect((await app.inject({ url: '/api/settings/location', headers: auth })).json()).toEqual({ location: null });
    const saved = await put({ postcode: '2000', suburb: 'sydney  south' });
    expect(saved.json().location).toEqual({ postcode: '2000', suburb: 'Sydney South', state: 'NSW' });
    expect((await app.inject({ url: '/api/settings/location', headers: auth })).json().location.state).toBe('NSW');
    const bad = await put({ postcode: '0123', suburb: 'Nowhere<script>' });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).not.toMatch(/0123|Nowhere/);
    expect((await put(null)).json()).toEqual({ location: null });
    expect((await app.inject({ url: '/api/settings/location' })).statusCode).toBe(401);
  });
});


describe('home stores', () => {
  test('lists stores in your state, sets and clears a choice; a listing shows stock only if read for that store', async () => {
    const put = (chain: string, storeId: string | null) => app.inject({ method: 'PUT', url: `/api/home-stores/${chain}`, headers: auth, payload: { storeId } });
    await app.inject({ method: 'PUT', url: '/api/settings/location', headers: auth, payload: { postcode: '2000', suburb: 'Sydney' } });
    const list = (await app.inject({ url: '/api/home-stores', headers: auth })).json();
    expect(list.state).toBe('NSW');
    const rebel = list.chains.find((c: { id: string }) => c.id === 'rebel');
    expect(rebel.stores.length).toBeGreaterThan(10);
    expect(rebel.stores.every((s: { state: string }) => s.state === 'NSW')).toBe(true);
    expect((await put('rebel', 'P999999')).statusCode).toBe(400);
    expect((await put('ikea', '446')).statusCode).toBe(400);
    expect((await put('rebel', 'P006')).json()).toEqual({ choice: 'P006' });

    const it = repo.createItem({ url: 'https://www.rebelsport.com.au/p/y-2.html', store: 'Rebel', domain: 'rebelsport.com.au', title: 'Ball' });
    const get = async () => (await app.inject({ url: `/api/items/${it.id}`, headers: auth })).json().item.homeStore;
    expect(await get()).toEqual({ name: 'Sydney City', stock: null, note: null });
    repo.db.prepare('UPDATE items SET store_stock = ? WHERE id = ?').run(JSON.stringify({ id: 'P006', stock: 'in_stock' }), it.id);
    expect(await get()).toEqual({ name: 'Sydney City', stock: 'in_stock', note: null });
    await put('rebel', 'P015'); // another store: the old reading isn't shown as this one's
    expect((await get()).stock).toBeNull();
    expect((await put('rebel', null)).json()).toEqual({ choice: null });
    expect(await get()).toBeNull();
    await app.inject({ method: 'PUT', url: '/api/settings/location', headers: { ...auth, 'content-type': 'application/json' }, payload: 'null' });
    repo.deleteItem(it.id);
  });
});

describe('memberships', () => {
  test('lists programs, saves yours, and a listing shows its member price with the price everyone pays', async () => {
    const list = (await app.inject({ url: '/api/settings/memberships', headers: auth })).json().programs;
    expect(list.find((p: { id: string }) => p.id === 'rebel')).toMatchObject({ name: 'rebel Active', memberPrices: true, member: false });
    expect(list.find((p: { id: string }) => p.id === 'repco').note).toMatch(/No member prices/);
    const put = await app.inject({ method: 'PUT', url: '/api/settings/memberships', headers: auth, payload: { programs: ['rebel'] } });
    expect(put.json()).toEqual({ programs: ['rebel'] });
    const res = await add({ url: 'https://www.rebelsport.com.au/p/target-set-1.html', title: 'Target set', priceCents: 9999, memberPriceCents: 7999, stock: 'in_stock' });
    const id = res.json().item.id;
    // What the add form saw is the first reading: your (member) price, both kept.
    expect(res.json().item.member).toEqual({ program: 'rebel Active', publicPriceCents: 9999 });
    expect(repo.history(id).map((h) => [h.price_cents, h.public_price_cents, h.member_price_cents])).toEqual([[7999, 9999, 7999]]);
    await app.inject({ method: 'PUT', url: '/api/settings/memberships', headers: auth, payload: { programs: [] } });
    expect((await app.inject({ url: `/api/items/${id}`, headers: auth })).json().item.member).toBeNull();
    expect(repo.history(id)[0]!.price_cents).toBe(9999);
    repo.deleteItem(res.json().item.id);
  });
});

describe('sizes', () => {
  test('a listing says what is in the pack where its store names contents; a kettle has no size', async () => {
    const food = await add({ url: 'https://www.petbarn.com.au/p/size-dog-food-13kg/9', title: 'Size Dog Food 13kg', priceCents: 11999, stock: 'in_stock' });
    expect(food.json().item.size).toEqual({ kind: 'weight', amount: 13000, text: '13 kg' });
    const kettle = await add({ url: 'https://www.davidjones.com/product/size-kettle-1-7l-9', title: 'Soft Top 1.7L Kettle', priceCents: 14900, stock: 'in_stock' });
    expect(kettle.json().item.size).toBeNull();
    repo.deleteItem(food.json().item.id); repo.deleteItem(kettle.json().item.id);
  });
});


describe('sale-week checking', () => {
  test('the sales and the next one; the setting saves within the usual interval', async () => {
    const res = (await app.inject({ url: '/api/sales', headers: auth })).json();
    expect(res).toMatchObject({ calendar: false, checking: { enabled: true, hours: 2 }, usualHours: 6, on: [] });
    expect(res.next).toHaveProperty('start');
    const put = await app.inject({ method: 'PUT', url: '/api/settings/sale-checking', headers: auth, payload: { enabled: true, hours: 3 } });
    expect(put.json()).toEqual({ enabled: true, hours: 3 });
    expect((await app.inject({ method: 'PUT', url: '/api/settings/sale-checking', headers: auth, payload: { enabled: true, hours: 12 } })).statusCode).toBe(400);
    await app.inject({ method: 'PUT', url: '/api/settings/sale-checking', headers: auth, payload: { enabled: true, hours: 2 } });
  });
});

describe('after-sale reports', () => {
  test('the list (without lines) and the next sale; one report in full; 404 for none', async () => {
    const report = { key: 'eofy-2026', id: 'eofy', name: 'EOFY sales', year: 2026, start: '2026-05-31', end: '2026-06-30', builtAt: '2026-07-01T08:00:00.000Z',
      counts: { new_low: 0, matched_low: 0, dropped: 0, went_up: 0, no_change: 1, added: 0 }, lines: [] };
    repo.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('sale_report:eofy-2026', JSON.stringify(report));
    const list = (await app.inject({ url: '/api/sale-reports', headers: auth })).json();
    expect(list.reports).toEqual([{ ...report, lines: undefined }].map(({ lines: _l, ...r }) => r));
    expect(list.next).toHaveProperty('name');
    expect((await app.inject({ url: '/api/sale-reports/eofy-2026', headers: auth })).json().report).toEqual(report);
    expect((await app.inject({ url: '/api/sale-reports/eofy-2025', headers: auth })).statusCode).toBe(404);
    repo.db.prepare("DELETE FROM settings WHERE key = 'sale_report:eofy-2026'").run();
  });
});
