import { beforeEach, describe, expect, test } from 'vitest';
import type { ProductData, SearchResult } from '@pricewatch/shared';
import { Finder } from '../src/finder.ts';
import { Scheduler } from '../src/scheduler.ts';
import { Alerter, type Alert } from '../src/alerts.ts';
import type { CheckOutcome, SearchCheck } from '../src/checker/types.ts';
import type { Repo } from '../src/repo.ts';
import { fail, newItem, ok, silentLog, testConfig, testRepo } from './helpers.ts';

// Store pages are faked by URL: search pages by prefix, product pages exactly.
const cfg = { ...testConfig(), DOMAIN_GAP_SECONDS: 0, PUBLIC_URL: 'https://pricewatch.example.ts.net' };
const OW = 'https://www.officeworks.com.au/shop/officeworks/search?q=';
const STAPLER = 'https://www.officeworks.com.au/shop/officeworks/p/fellowes-lx820-classic-desktop-stapler-full-strip-white-fel5011401';
const LX840 = 'https://www.officeworks.com.au/shop/officeworks/p/fellowes-lx840-easypress-stapler-half-strip-white-fel5011701';
const AMZ = 'https://www.amazon.com.au/dp/B0STAPLER1';

let repo: Repo;
let searches: string[];
let opens: string[];
let sent: Alert[];
let searchPages: Record<string, SearchCheck | ((url: string) => SearchCheck)>;
let productPages: Record<string, CheckOutcome>;

const results = (...r: SearchResult[]): SearchCheck => ({ status: 'ok', httpStatus: 200, durationMs: 1, outcome: { ok: r.length > 0, error: r.length ? undefined : 'no_results', extractor: 'x', store: 'x', landedOnProduct: false, results: r } });
const page = (p: Partial<ProductData>) => ok({ stock: 'in_stock', ...p });

function finder(over: Partial<ConstructorParameters<typeof Finder>[0]> = {}) {
  const alerter = new Alerter(repo, cfg, async (a) => { sent.push(a); }, silentLog);
  const scheduler = new Scheduler(repo, cfg, async () => fail('timeout'), silentLog);
  return new Finder({
    repo, cfg, log: silentLog, pollMs: 2, alerter: () => alerter,
    acquire: (d) => scheduler.tryAcquire(d),
    search: async (url) => {
      searches.push(url);
      const hit = Object.entries(searchPages).find(([prefix]) => url.startsWith(prefix))?.[1];
      return typeof hit === 'function' ? hit(url) : hit ?? results();
    },
    check: async (url) => { opens.push(url); return productPages[url] ?? fail('nav_error'); },
    ...over,
  });
}

/** The stapler, tracked at JB Hi-Fi (a made-up listing) with its barcode. */
function stapler() {
  const it = repo.createItem(newItem({ title: 'Fellowes LX820 Classic Desktop Stapler', gtin: '043859800070', brand: 'Fellowes' }));
  repo.db.prepare("UPDATE items SET price_cents = 2100, stock = 'in_stock' WHERE id = ?").run(it.id);
  return it;
}

beforeEach(() => {
  repo = testRepo();
  searches = []; opens = []; sent = [];
  searchPages = {
    [OW]: results(
      { url: STAPLER, title: 'Fellowes LX820 Classic Desktop Stapler Full Strip White', priceCents: 2100 },
      { url: LX840, title: 'Fellowes LX840 EasyPress Stapler Half Strip White', priceCents: 2400 },
    ),
    'https://www.amazon.com.au/s?k=': results({ url: AMZ, title: 'Deli LX820 Classic Desktop Stapler', priceCents: 1500 }),
    'https://www.bunnings.com.au/': { status: 'blocked', httpStatus: 403, durationMs: 1, error: 'blocked (HTTP 403: Access Denied)' },
  };
  productPages = {
    [STAPLER]: page({ title: 'Fellowes LX820 Classic Desktop Stapler Full Strip White', priceCents: 2100, gtin: '043859800070', brand: 'Fellowes', canonicalUrl: STAPLER, imageUrl: 'https://img.example/s.jpg' }),
    [AMZ]: page({ title: 'Deli LX820 Classic Desktop Stapler', priceCents: 1500, brand: 'Deli' }),
  };
});

describe('a find', () => {
  test('searches each store, confirms by opening, keeps matches, alerts once at the end', async () => {
    const g = stapler().group_id;
    const f = finder();
    const id = f.start(g, ['officeworks', 'goodguys', 'amazon-au', 'bunnings']);
    await f.idle();
    const run = f.get(id)!;
    expect(run.status).toBe('done');
    expect(run.progress).toEqual({ done: 4, total: 4 });
    expect(Object.fromEntries(run.stores.map((s) => [s.id, [s.status, s.queryKind, s.error]]))).toEqual({
      officeworks: ['done', 'gtin', null],          // no model number: the barcode, which Officeworks' search takes
      goodguys: ['not_found', 'title', null],       // its search doesn't take barcodes: the name; nothing came back
      'amazon-au': ['not_found', 'title', null],    // a Deli stapler: other brand
      bunnings: ['failed', 'title', 'the store blocked the search'],
    });
    expect(searches.find((u) => u.startsWith(OW))).toBe(`${OW}043859800070`);
    expect(searches.find((u) => u.includes('goodguys'))).toBe('https://www.thegoodguys.com.au/search?q=Fellowes%20LX820%20Classic%20Desktop%20Stapler');
    // The LX840 scored too low to open; the Amazon result was opened and turned down.
    expect(opens.sort()).toEqual([AMZ, STAPLER]);
    expect(run.results).toEqual([expect.objectContaining({
      store: 'Officeworks', url: STAPLER, priceCents: 2100, match: 'strong', reason: 'gtin', flags: [], imageUrl: 'https://img.example/s.jpg', trackedItemId: null, trackedHere: false,
    })]);
    expect(sent).toEqual([expect.objectContaining({
      kind: 'found', itemId: null, dedupeKey: `find:${id}`, priority: 'default', title: 'Found: Fellowes LX820 Classic Desktop Stapler',
      message: 'At 1 other store, cheapest $21 at Officeworks\n1 with the same barcode or model number\nTick the ones to track.\nCouldn\'t search: Bunnings',
      url: `https://pricewatch.example.ts.net/#/find/${id}`,
    })]);
    expect(f.lastFor(g)).toMatchObject({ id, status: 'done', found: 1 });
    // Two listings at one store count as one store, like the alert.
    repo.db.prepare("INSERT INTO find_results (run_id, store_id, store, url, title, match, reason, score) VALUES (?, 'officeworks', 'Officeworks', 'https://www.officeworks.com.au/x', 'x', 'possible', 'title', 0.6)").run(id);
    expect(f.lastFor(g)!.found).toBe(1);
  });

  test('no PUBLIC_URL: the alert has no tap link', async () => {
    const g = stapler().group_id;
    const alerter = new Alerter(repo, cfg, async (a) => { sent.push(a); }, silentLog);
    const f = finder({ cfg: { ...cfg, PUBLIC_URL: undefined }, alerter: () => alerter });
    f.start(g, ['goodguys']);
    await f.idle();
    expect(sent.map((a) => [a.title, a.url])).toEqual([['Not found elsewhere: Fellowes LX820 Classic Desktop Stapler', undefined]]);
  });

  test('falls back to the next query when nothing worth opening comes back', async () => {
    const it = stapler();
    repo.db.prepare("UPDATE groups SET mpn = 'FEL5011401' WHERE id = ?").run(it.group_id);
    searchPages[OW] = (url) => (url.endsWith('FEL5011401') ? results({ url: LX840, title: 'Fellowes Laminator A4' }) : (searchPages.ow2 as SearchCheck));
    searchPages.ow2 = results({ url: STAPLER, title: 'Fellowes LX820 Stapler' });
    const f = finder();
    const id = f.start(it.group_id, ['officeworks']);
    await f.idle();
    expect(searches).toEqual([`${OW}FEL5011401`, `${OW}043859800070`]);
    expect(f.get(id)!.stores[0]).toMatchObject({ status: 'done', queryKind: 'gtin', searches: 2, opened: 1 });
  });

  test('a search that opens the product page needs no second load', async () => {
    const g = stapler().group_id;
    searchPages[OW] = { ...results({ url: STAPLER, title: 'Fellowes LX820 Classic Desktop Stapler', gtin: '043859800070', priceCents: 2100 }), landed: productPages[STAPLER]!.result };
    searchPages[OW].outcome!.landedOnProduct = true;
    const f = finder();
    const id = f.start(g, ['officeworks']);
    await f.idle();
    expect(opens).toEqual([]);
    expect(f.get(id)!.results).toEqual([expect.objectContaining({ match: 'strong', flags: [], imageUrl: 'https://img.example/s.jpg' })]);
  });

  test('a product page that won\'t open still counts on the search card, flagged unconfirmed', async () => {
    const g = stapler().group_id;
    delete productPages[STAPLER];
    const f = finder();
    const id = f.start(g, ['officeworks']);
    await f.idle();
    expect(f.get(id)!.results).toEqual([expect.objectContaining({ url: STAPLER, match: 'possible', reason: 'title', flags: ['unconfirmed'], stock: 'unknown' })]);
  });

  test('listings already tracked: this product\'s own are skipped, another product\'s are marked', async () => {
    const g = stapler().group_id;
    const other = repo.createItem(newItem({ url: AMZ, title: 'Deli stapler', store: 'Amazon AU', domain: 'amazon.com.au' }));
    productPages[AMZ] = page({ title: 'Fellowes LX820 Classic Desktop Stapler', priceCents: 1500, brand: 'Fellowes' });
    const mine = repo.createItem(newItem({ url: STAPLER, title: 'Stapler', store: 'Officeworks', domain: 'officeworks.com.au', groupId: g }));
    const f = finder();
    const id = f.start(g, ['officeworks', 'amazon-au']);
    await f.idle();
    const run = f.get(id)!;
    expect(opens).toEqual([AMZ]);
    expect(run.results).toEqual([expect.objectContaining({ url: AMZ, trackedItemId: other.id, trackedHere: false })]);
    expect(mine.group_id).toBe(g);
    expect(f.lastFor(g)!.found).toBe(0); // nothing new to track
    expect(sent[0]!.title).toBe('Not found elsewhere: Fellowes LX820 Classic Desktop Stapler');
  });

  test('one find per product at a time; others queue and run in order', async () => {
    const a = stapler().group_id;
    const b = repo.createItem(newItem({ url: 'https://www.jbhifi.com.au/products/b', title: 'Other thing' })).group_id;
    const f = finder();
    const r1 = f.start(a, ['goodguys']);
    expect(f.start(a, ['officeworks'])).toBe(r1);
    const r2 = f.start(b, ['goodguys']);
    await f.idle();
    expect([f.get(r1)!.status, f.get(r2)!.status]).toEqual(['done', 'done']);
    expect(sent).toHaveLength(2);
  });

  test('cancel stops it without an alert', async () => {
    const g = stapler().group_id;
    let f!: Finder;
    // The first search runs before start() returns: the run is the only one, id 1.
    searchPages[OW] = () => { f.cancel(1); return results(); };
    f = finder();
    const id = f.start(g, ['officeworks', 'goodguys', 'amazon-au']);
    await f.idle();
    expect(f.get(id)!.status).toBe('cancelled');
    expect(f.get(id)!.etaSeconds).toBeNull();
    expect(searches).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  test('a restart picks up where it was; stores already finished aren\'t searched again', async () => {
    const g = stapler().group_id;
    repo.db.prepare("INSERT INTO find_runs (id, group_id, status, created_at, started_at) VALUES (7, ?, 'running', 'x', 'x')").run(g);
    repo.db.prepare("INSERT INTO find_stores (run_id, store_id, store, status) VALUES (7, 'goodguys', 'The Good Guys', 'not_found'), (7, 'officeworks', 'Officeworks', 'searching')").run();
    const f = finder();
    f.resume();
    await f.idle();
    expect(searches.every((u) => u.startsWith(OW))).toBe(true);
    expect(f.get(7)).toMatchObject({ status: 'done', progress: { done: 2, total: 2 } });
    expect(sent).toHaveLength(1);
  });

  test('time left while running: what the unfinished stores still need', async () => {
    const g = stapler().group_id;
    let f!: Finder;
    const seen: (number | null)[] = [];
    // Look at the estimate from inside each search (while the find is running).
    searchPages[OW] = () => { seen.push(f.get(1)!.etaSeconds); return results(); };
    searchPages['https://www.thegoodguys.com.au/'] = () => { seen.push(f.get(1)!.etaSeconds); return results(); };
    f = finder();
    const id = f.start(g, ['officeworks', 'goodguys']);
    await f.idle();
    // Officeworks: barcode + name = 2 queries, 4 loads expected; Good Guys: name only, 3.
    // During the first search (already counted): 3 + 3 loads left, one at a time,
    // 20 s each (the test's gap is 0, so the per-store gaps don't dominate).
    expect(seen[0]).toBe(6 * 20);
    expect(seen.every((x, i) => i === 0 || x! <= seen[i - 1]!)).toBe(true); // only goes down
    expect(f.get(id)!.etaSeconds).toBeNull();
  });

  test('after a restart with nothing to resume, a new find still starts (as on the live server)', async () => {
    const g = stapler().group_id;
    const f = finder();
    f.resume(); // empty queue: the loop has nothing to do
    await f.idle();
    const id = f.start(g, ['officeworks']);
    await f.idle();
    expect(f.get(id)!.status).toBe('done');
  });

  test('deleting the product mid-find (or merging it away) takes the find with it', async () => {
    const it = stapler();
    let f!: Finder;
    searchPages[OW] = () => { repo.deleteItem(it.id); return results({ url: STAPLER, title: 'Fellowes LX820 Classic Desktop Stapler' }); };
    f = finder();
    const id = f.start(it.group_id, ['officeworks', 'goodguys']);
    await f.idle();
    expect(f.get(id)).toBeUndefined();
    expect(repo.db.prepare('SELECT COUNT(*) AS n FROM find_stores').get()).toEqual({ n: 0 });
    expect(sent).toEqual([]);
  });

  test('tracking ticked results adds them to the product, once', async () => {
    const g = stapler().group_id;
    const f = finder();
    const id = f.start(g, ['officeworks']);
    await f.idle();
    const [r] = f.get(id)!.results;
    const t = f.track(id, [r!.id, r!.id, 999])!;
    expect(t.skipped).toBe(1);
    expect(t.added).toHaveLength(1);
    expect(t.added[0]).toMatchObject({ group_id: g, url: STAPLER, store: 'Officeworks', domain: 'officeworks.com.au', gtin: '043859800070', brand: 'Fellowes', image_url: 'https://img.example/s.jpg' });
    expect(repo.lastHistory(t.added[0]!.id)).toMatchObject({ price_cents: 2100, stock: 'in_stock', source: 'extension' });
    expect(f.get(id)!.results[0]).toMatchObject({ trackedItemId: t.added[0]!.id, trackedHere: true });
    expect(f.track(id, [r!.id])).toEqual({ added: [], skipped: 1 });
    expect(f.lastFor(g)!.found).toBe(0);
  });

  test('store choices remember what was left unticked, and skip stores the product is at', async () => {
    const g = stapler().group_id;
    const f = finder();
    const flat = (gid: number) => f.storeChoices(gid).flatMap((s) => s.stores);
    expect(flat(g).find((s) => s.id === 'jbhifi')).toMatchObject({ inGroup: true, checked: false });
    expect(flat(g).filter((s) => s.checked)).toHaveLength(flat(g).length - 1);
    f.start(g, flat(g).filter((s) => s.checked && !['bcf', 'rebel'].includes(s.id)).map((s) => s.id));
    await f.idle();
    const other = repo.createItem(newItem({ url: 'https://www.bcf.com.au/p/x', title: 'Esky', store: 'BCF', domain: 'bcf.com.au' })).group_id;
    const st = Object.fromEntries(flat(other).map((s) => [s.id, s.checked]));
    expect([st.bcf, st.rebel, st.jbhifi, st.officeworks]).toEqual([false, false, true, true]);
  });
});
