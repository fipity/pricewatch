import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Health, BackupStatus } from '../src/lib/types.ts';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { buildApp } from '../../server/src/api.ts';
import { loadConfig } from '../../server/src/config.ts';
import { openDb } from '../../server/src/db.ts';
import { Repo } from '../../server/src/repo.ts';
import { Scheduler } from '../../server/src/scheduler.ts';
import { Alerter } from '../../server/src/alerts.ts';
import { recordCheck } from '../../server/src/record.ts';
import type { CheckOutcome } from '../../server/src/checker/types.ts';

// The built extension (vite --mode e2e: same code, plus <all_urls> host access so
// tests needn't click the toolbar button) in real Chromium, against a real
// pricewatch server on an in-memory database. Shop pages are saved fixtures.
const EXT = `${import.meta.dirname}/../dist-e2e`;
const ID = 'ploodebgkbdjiallbcdflmimehohfbdj'; // fixed by the manifest key
const SHOTS = `${import.meta.dirname}/.shots`;
const KEY = 'e2e-key-0123456789abcdef';
const fixture = (n: string) => readFileSync(`${import.meta.dirname}/../../shared/test/fixtures/${n}.html`, 'utf8');
const PAGES: Record<string, string> = {
  'https://www.jbhifi.com.au/products/google-tv-streamer-4k': fixture('jbhifi-instock'),
  'https://news.example.com/2026/budget': fixture('generic/not-product'),
  'https://shop.example.com.au/p/coming-soon': fixture('generic/no-price'),
};
// A store that blocks the server: tracked browse-only, read while you browse.
const productPage = (name: string, price: string) => `<!doctype html><html><head><title>${name}</title>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":${JSON.stringify(name)},"sku":"KO-50","offers":{"@type":"Offer","price":"${price}","priceCurrency":"AUD","availability":"https://schema.org/InStock"}}</script>
</head><body><h1>${name}</h1><p>$${price}</p></body></html>`;
const KOGAN = 'https://www.kogan.com/au/buy/kogan-50-4k-tv/';
const KOGAN2 = 'https://www.kogan.com/au/buy/kogan-65-4k-tv/';
PAGES[KOGAN] = productPage('Kogan 50" 4K TV', '349.00');
PAGES[KOGAN2] = productPage('Kogan 65" 4K TV', '599.00');
const sentAlerts: { kind: string; title: string; message: string }[] = [];
const silent = { info() {}, warn() {}, error() {}, debug() {}, child() { return silent; } } as any;

let ctx: BrowserContext;
let server: ReturnType<typeof buildApp>;
let repo: Repo;
let base: string;
// The server's packed extension (for the "out of date" notice) and its health, set by tests.
const packDir = mkdtempSync(join(tmpdir(), 'pw-ext-pack-'));
const cfg = loadConfig({ API_KEY: KEY, DB_PATH: ':memory:', CHECK_JITTER_MINUTES: '0', EXTENSION_DIR: packDir });
let health: Health = { unwell: false, since: null, reasons: [], details: [], checkedAt: null };
let backup: BackupStatus = { enabled: true, keep: 14, last: null, error: null, nextAt: null };
const ext = (path: string) => `chrome-extension://${ID}/${path}`;

beforeAll(async () => {
  repo = new Repo(openDb(':memory:'));
  const check = async (): Promise<CheckOutcome> => ({ status: 'ok', httpStatus: 200, durationMs: 5, result: { ok: true, extractor: 'jbhifi', store: 'JB Hi-Fi', version: '1', sources: {}, product: { priceCents: 14900, stock: 'in_stock' } } });
  const alerter = new Alerter(repo, cfg, async (a) => { sentAlerts.push(a); }, silent);
  const scheduler = new Scheduler(repo, cfg, check, silent, (ev) => alerter.onCheck(ev).then(() => {}));
  server = buildApp({ cfg, repo, scheduler: () => scheduler, alerter: () => alerter, watchdog: () => ({ state: () => health }) as any, backups: () => ({ status: () => backup }) as any });
  await server.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}`;
  ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', viewport: { width: 1200, height: 800 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  await ctx.route(/^https:\/\/(www\.jbhifi\.com\.au|news\.example\.com|shop\.example\.com\.au|www\.kogan\.com)\//, (r) => {
    const u = r.request().url().split('?')[0]!;
    const body = PAGES[u] ?? PAGES[u + '/'];
    return body ? r.fulfill({ body, contentType: 'text/html' }) : r.abort();
  });
  mkdirSync(SHOTS, { recursive: true });
  // Reading tracked pages as you browse stays off until its own tests (the
  // others open tracked pages and expect only what they do themselves).
  const p = await ctx.newPage();
  await p.goto(ext('options.html'));
  await p.evaluate(() => chrome.storage.local.set({ browseUpdates: false }));
  await p.close();
});
afterAll(async () => { await ctx?.close(); await server?.close(); });

async function setServer(page: Page, url: string, key = KEY) {
  await page.goto(ext('options.html'));
  await page.fill('#server-url', url);
  await page.fill('#api-key', key);
  await page.click('button[type=submit]');
}

/** Open a shop page in a tab and the popup pointed at it (as the toolbar popup would be). */
async function popupFor(url: string): Promise<Page> {
  const shop = await ctx.newPage();
  await shop.goto(url);
  const popup = await ctx.newPage();
  await popup.setViewportSize({ width: 400, height: 600 });
  await popup.goto(ext('popup.html'));
  const tabId = await popup.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0]!.id!, url);
  await popup.goto(ext(`popup.html?tab=${tabId}`));
  return popup;
}

describe('options', () => {
  test('save + test connection, and a wrong key is reported', async () => {
    const page = await ctx.newPage();
    await setServer(page, base, 'wrong-key-0000000000000');
    await expect.poll(() => page.textContent('#result')).toMatch(/rejected the API key/);
    await setServer(page, base.replace('http://', '')); // scheme added automatically
    await expect.poll(() => page.textContent('#result')).toMatch(/Connected to pricewatch 0\.1\.0/);
    expect(await page.inputValue('#server-url')).toBe(base);
    await page.screenshot({ path: `${SHOTS}/options.png` });
    await page.close();
  });
});

describe('popup', () => {
  test('track this page: reads the product, confirm, item is added', async () => {
    const popup = await popupFor('https://www.jbhifi.com.au/products/google-tv-streamer-4k');
    await popup.click('#track');
    await popup.waitForSelector('form.confirm');
    const facts = await popup.textContent('form.confirm');
    expect(facts).toContain('$159');
    expect(facts).toContain('$219');
    expect(facts).toContain('In stock');
    expect(facts).toContain('JB Hi-Fi');
    await popup.screenshot({ path: `${SHOTS}/popup-confirm.png` });
    await popup.fill('form.confirm input[aria-label="Big drop threshold (%)"]', '15');
    await popup.fill('form.confirm input[aria-label="Target price ($)"]', '139.50');
    await popup.click('form.confirm button[type=submit]');
    await popup.waitForSelector('.notice.ok');
    const item = repo.items()[0]!;
    expect(item).toMatchObject({ url: 'https://www.jbhifi.com.au/products/google-tv-streamer-4k', store: 'JB Hi-Fi', title: 'Google TV Streamer 4K', gtin: '810037291247', drop_threshold_pct: 15, target_price_cents: 13950 });
    expect(repo.history(item.id)).toMatchObject([{ source: 'extension', price_cents: 15900, was_price_cents: 21900, stock: 'in_stock' }]);
    await expect.poll(() => popup.locator('li.item').count()).toBe(1);
    // Reopen on the same page: it says it's tracked instead of offering the button.
    await popup.reload();
    await popup.waitForSelector('.tracked-note');
    await popup.close();
  });

  test('not a product page / price not found', async () => {
    const a = await popupFor('https://news.example.com/2026/budget');
    await a.click('#track');
    await a.waitForSelector('[data-error="not_product"]');
    expect(await a.textContent('[data-error]')).toMatch(/Not a product page/);
    await a.screenshot({ path: `${SHOTS}/popup-not-product.png` });
    const b = await popupFor('https://shop.example.com.au/p/coming-soon');
    await b.click('#track');
    await b.waitForSelector('[data-error="price_not_found"]');
    expect(await b.textContent('[data-error]')).toMatch(/Coming Soon Console/);
  });

  test('item settings, check now and delete', async () => {
    const popup = await popupFor('https://news.example.com/2026/budget');
    await popup.waitForSelector('li.item');
    await popup.click('li.item .item-row');
    await popup.uncheck('.details input[type=checkbox] >> nth=0');
    await expect.poll(() => repo.items()[0]!.alert_any_drop).toBe(0);
    await popup.fill('.details input[aria-label="Big drop threshold (%)"]', '25');
    await popup.press('.details input[aria-label="Big drop threshold (%)"]', 'Tab');
    await expect.poll(() => repo.items()[0]!.drop_threshold_pct).toBe(25);
    await popup.click('text=Check now');
    await popup.waitForSelector('.details .notice.ok');
    expect(await popup.textContent('.details .notice.ok')).toContain('$149');
    // Target price: $150 is above the checked $149, so the row says it's at target.
    await popup.fill('.details input[aria-label="Target price ($)"]', '150');
    await popup.press('.details input[aria-label="Target price ($)"]', 'Tab');
    await expect.poll(() => repo.items()[0]!.target_price_cents).toBe(15000);
    await popup.waitForSelector('.badge.target.hit');
    expect(await popup.textContent('.badge.target')).toBe('At target $150');
    await popup.screenshot({ path: `${SHOTS}/popup-target.png` });
    await popup.fill('.details input[aria-label="Target price ($)"]', '');
    await popup.press('.details input[aria-label="Target price ($)"]', 'Tab');
    await expect.poll(() => repo.items()[0]!.target_price_cents).toBeNull();
    await popup.waitForSelector('.badge.target', { state: 'detached' });
    await popup.screenshot({ path: `${SHOTS}/popup-list.png` });
    await popup.click('text=Delete');
    await popup.click('text=Really delete?');
    await expect.poll(() => repo.items().length).toBe(0);
  });

  test('server unreachable and not configured', async () => {
    const page = await ctx.newPage();
    await setServer(page, 'http://127.0.0.1:9'); // nothing listens on port 9
    const popup = await popupFor('https://news.example.com/2026/budget');
    await popup.waitForSelector('[data-error="unreachable"]');
    expect(await popup.textContent('[data-error]')).toMatch(/Server unreachable/);
    expect(await popup.isDisabled('#track')).toBe(true);
    await popup.screenshot({ path: `${SHOTS}/popup-unreachable.png` });
    await page.evaluate(() => chrome.storage.local.clear().then(() => chrome.storage.local.set({ browseUpdates: false })));
    await popup.reload();
    await popup.waitForSelector('[data-error="not_configured"]');
    await setServer(page, base);
  });
});

describe('product groups', () => {
  test('suggested on track, cheapest highlighted, separate, regroup, rename', async () => {
    // Another store already tracks the same product (same barcode as the JB page).
    const gg = repo.createItem({ url: 'https://www.thegoodguys.com.au/google-tv-streamer-4k', store: 'The Good Guys', domain: 'thegoodguys.com.au', title: 'Google TV Streamer 4K - Porcelain', gtin: '810037291247' });
    recordCheck(repo, cfg, gg.id, { status: 'ok', durationMs: 1, result: { ok: true, extractor: 'x', store: 'x', version: '1', sources: {}, product: { priceCents: 13900, stock: 'in_stock' } } }, 'schedule', new Date(), new Date());

    const popup = await popupFor('https://www.jbhifi.com.au/products/google-tv-streamer-4k');
    await popup.click('#track');
    await popup.waitForSelector('fieldset.group-choice');
    expect(await popup.textContent('fieldset.group-choice')).toMatch(/Google TV Streamer 4K - Porcelain.*The Good Guys · \$139 · same barcode/);
    expect(await popup.isChecked(`fieldset.group-choice input[value="${gg.group_id}"]`)).toBe(true);
    await popup.screenshot({ path: `${SHOTS}/popup-suggest.png` });
    await popup.click('form.confirm button[type=submit]');
    await popup.waitForSelector('li.item.group');
    const jb = repo.itemByUrl('https://www.jbhifi.com.au/products/google-tv-streamer-4k')!;
    expect(jb.group_id).toBe(gg.group_id);
    expect(await popup.locator('li.group .store-row').count()).toBe(2);
    expect(await popup.textContent('li.group .group-head')).toMatch(/from \s*\$139 at The Good Guys\s*· 2 stores/);
    expect(await popup.textContent('.store-row.cheapest')).toMatch(/The Good Guys\$139.*Cheapest/);
    await popup.screenshot({ path: `${SHOTS}/popup-group.png` });

    // Separate the JB listing into its own product.
    await popup.click(`.store-row[data-item="${jb.id}"] .store-line`);
    await popup.click('text=Separate');
    await expect.poll(() => repo.item(jb.id)!.group_id).not.toBe(gg.group_id);
    await popup.waitForSelector('li.item.group', { state: 'detached' });

    // Put it back with "Same product as…".
    // (Separate leaves the listing open.)
    await popup.selectOption(`li.item[data-item="${jb.id}"] select`, String(gg.group_id));
    await expect.poll(() => repo.item(jb.id)!.group_id).toBe(gg.group_id);
    await popup.waitForSelector('li.item.group');

    // Rename the product.
    await popup.click('li.group .group-head');
    await popup.fill('.group-details input[type=text]', 'Google TV Streamer');
    await popup.press('.group-details input[type=text]', 'Tab');
    await expect.poll(() => repo.group(gg.group_id)!.name).toBe('Google TV Streamer');
    await popup.waitForSelector('li.group .group-head .title >> text=Google TV Streamer');
    await popup.emulateMedia({ colorScheme: 'dark' }); await popup.screenshot({ path: `${SHOTS}/popup-group-dark.png` });
    repo.deleteItem(jb.id); repo.deleteItem(gg.id);
    await popup.close();
  });
});

describe('sale patterns in the popup', () => {
  test('a listing with days of history shows its low, typical and the note', async () => {
    const day = (n: number) => new Date(Date.now() - n * 86_400_000);
    const it = repo.createItem({ url: 'https://www.jbhifi.com.au/products/stats-demo', store: 'JB Hi-Fi', domain: 'jbhifi.com.au', title: 'Stats Demo' }, day(20));
    const ok = (priceCents: number): CheckOutcome => ({ status: 'ok', durationMs: 1, result: { ok: true, extractor: 'x', store: 'x', version: '1', sources: {}, product: { priceCents, stock: 'in_stock' } } });
    recordCheck(repo, cfg, it.id, ok(20000), 'schedule', day(20), day(20));
    recordCheck(repo, cfg, it.id, ok(18000), 'schedule', day(2), day(2));
    recordCheck(repo, cfg, it.id, ok(18000), 'schedule', day(0), day(0));
    const popup = await popupFor('https://news.example.com/2026/budget');
    await popup.click(`li.item[data-item="${it.id}"] .item-row`);
    expect(await popup.textContent('.details .stats')).toBe('Lowest since tracking began (20 days). Low (since tracking began, 20 days) $180 · typical $200 · this price 2 days');
    // Saving a setting keeps the line (the PATCH response has no stats).
    await popup.uncheck('.details input[type=checkbox] >> nth=0');
    await expect.poll(() => repo.item(it.id)!.alert_any_drop).toBe(0);
    await popup.waitForSelector('.details .stats');
    await popup.screenshot({ path: `${SHOTS}/popup-stats.png` });
    repo.deleteItem(it.id);
    await popup.close();
  });
});

describe('price-match hints in the popup', () => {
  test('the product card and the store that would beat it say so, with how to claim it', async () => {
    const ok = (priceCents: number): CheckOutcome => ({ status: 'ok', durationMs: 1, result: { ok: true, extractor: 'x', store: 'x', version: '1', sources: {}, product: { priceCents, stock: 'in_stock' } } });
    const ow = repo.createItem({ url: 'https://www.officeworks.com.au/shop/officeworks/p/sony-wh1000xm6', store: 'Officeworks', domain: 'officeworks.com.au', title: 'Sony WH-1000XM6', gtin: '4548736162624' });
    const jb = repo.createItem({ url: 'https://www.jbhifi.com.au/products/sony-wh-1000xm6', store: 'JB Hi-Fi', domain: 'jbhifi.com.au', title: 'Sony WH-1000XM6', gtin: '4548736162624', groupId: ow.group_id });
    recordCheck(repo, cfg, ow.id, ok(41800), 'schedule', new Date(), new Date());
    recordCheck(repo, cfg, jb.id, ok(39900), 'schedule', new Date(), new Date());
    const popup = await popupFor('https://news.example.com/2026/budget');
    const card = popup.locator(`li.group[data-group="${ow.group_id}"]`);
    expect(await card.locator('.group-head .pm-summary').textContent()).toBe('JB Hi-Fi has it for $399: Officeworks beats that by 5%, about $379.05');
    await card.locator(`.store-row[data-item="${ow.id}"] .store-line`).click();
    const pm = popup.locator('.details .pm');
    expect(await pm.locator('.pm-claim').textContent()).toMatch(/^In an Officeworks store or by phone on 1300 633 423/);
    expect(await pm.locator('.pm-all').getAttribute('href')).toMatch(/\/#\/price-match$/);
    await popup.screenshot({ path: `${SHOTS}/popup-price-match.png` });
    repo.deleteItem(ow.id); repo.deleteItem(jb.id);
    await popup.close();
  });
});

describe('wrong-product warnings in the popup', () => {
  test('the product says how many may be a different item; Separate makes the XM5 page its own product', async () => {
    const ok = (priceCents: number): CheckOutcome => ({ status: 'ok', durationMs: 1, result: { ok: true, extractor: 'x', store: 'x', version: '1', sources: {}, product: { priceCents, stock: 'in_stock' } } });
    const jb = repo.createItem({ url: 'https://www.jbhifi.com.au/products/xm6-pop', store: 'JB Hi-Fi', domain: 'jbhifi.com.au', title: 'Sony WH-1000XM6 Headphones', gtin: '4548736162624' });
    const ow = repo.createItem({ url: 'https://www.officeworks.com.au/shop/officeworks/p/xm6-pop', store: 'Officeworks', domain: 'officeworks.com.au', title: 'Sony WH-1000XM6', gtin: '4548736162624', groupId: jb.group_id });
    const my = repo.createItem({ url: 'https://www.myer.com.au/p/xm5-pop', store: 'Myer', domain: 'myer.com.au', title: 'WH-1000XM5 Premium Noise Cancelling Headphones', groupId: jb.group_id });
    for (const [it, c] of [[jb, 54900], [ow, 52900], [my, 39900]] as const) recordCheck(repo, cfg, it.id, ok(c), 'schedule', new Date(), new Date());
    const popup = await popupFor('https://news.example.com/2026/budget');
    const card = popup.locator(`li.group[data-group="${jb.group_id}"]`);
    expect(await card.locator('.flag-summary').textContent()).toBe('⚠ 1 store may be a different item');
    expect(await card.locator('.group-head').textContent()).toContain('from $529 at Officeworks');
    await card.locator(`.store-row[data-item="${my.id}"] .store-line`).click();
    expect(await popup.locator('.details .idflag').textContent()).toContain('WH-1000XM5 here, WH-1000XM6 on the others');
    await popup.screenshot({ path: `${SHOTS}/popup-identity-flag.png` });
    await popup.click('.details .idflag button:has-text("Separate")');
    await expect.poll(() => repo.item(my.id)!.group_id).not.toBe(jb.group_id);
    await popup.waitForSelector(`li.group[data-group="${jb.group_id}"]:not(:has(.flag-summary))`);
    for (const it of [jb, ow, my]) repo.deleteItem(it.id);
    await popup.close();
  });
});

describe('I bought this in the popup', () => {
  test('mark it bought at a price you type; the listing line and the store’s returns window show', async () => {
    const ok = (priceCents: number): CheckOutcome => ({ status: 'ok', durationMs: 1, result: { ok: true, extractor: 'x', store: 'x', version: '1', sources: {}, product: { priceCents, stock: 'in_stock' } } });
    const a = repo.createItem({ url: 'https://www.jbhifi.com.au/products/bought-pop', store: 'JB Hi-Fi', domain: 'jbhifi.com.au', title: 'Bought Pop Speaker' });
    recordCheck(repo, cfg, a.id, ok(29900), 'schedule', new Date(), new Date());
    const popup = await popupFor('https://news.example.com/2026/budget');
    await popup.locator(`[data-item="${a.id}"]`).first().click();
    await popup.click('.details .purchase button:has-text("I bought this")');
    await popup.fill('.details .buy-form input[type=number]', '319');
    await popup.click('.details .buy-form button[type=submit]');
    await popup.waitForSelector('.details .purchase strong');
    expect(await popup.textContent('.details .purchase strong')).toMatch(/^Bought for \$319 on \d+ \w{3}$/);
    expect(await popup.textContent('.details .bought-down')).toBe(' · $20 cheaper now');
    expect(await popup.textContent('.details .purchase')).toContain('JB Hi-Fi takes change-of-mind returns for 30 days');
    expect(await popup.textContent(`[data-item="${a.id}"] .bought`)).toMatch(/^Bought for \$319 on \d+ \w{3} · returns until \d+ \w{3}$/);
    await popup.screenshot({ path: `${SHOTS}/popup-bought.png` });
    repo.deleteItem(a.id);
    await popup.close();
  });
});

describe('automatic re-search in the popup', () => {
  test('a product’s details have the switch, and it saves', async () => {
    const a = repo.createItem({ url: 'https://www.jbhifi.com.au/products/auto-pop', store: 'JB Hi-Fi', domain: 'jbhifi.com.au', title: 'Auto Pop' });
    const b = repo.createItem({ url: 'https://www.officeworks.com.au/shop/officeworks/p/auto-pop', store: 'Officeworks', domain: 'officeworks.com.au', title: 'Auto Pop', groupId: a.group_id });
    const popup = await popupFor('https://news.example.com/2026/budget');
    await popup.click(`li.group[data-group="${a.group_id}"] .group-head`);
    const field = popup.locator('.group-details .auto-find');
    expect(await field.locator('label').textContent()).toBe('Search other stores again automatically (every 30 days, at night)');
    await field.locator('input').uncheck();
    await expect.poll(() => repo.group(a.group_id)!.auto_find).toBe(0);
    repo.deleteItem(a.id); repo.deleteItem(b.id);
    await popup.close();
  });
});

describe('history chart', () => {
  test('three stores, gaps, legend toggle, tooltip and summary; light and dark', async () => {
    const day = (n: number) => new Date(Date.now() - n * 86_400_000);
    const add = (url: string, store: string, groupId?: number) => repo.createItem({ url, store, domain: new URL(url).hostname, title: 'Google TV Streamer 4K', groupId }, day(100));
    const a = add('https://www.jbhifi.com.au/products/gts', 'JB Hi-Fi');
    const b = add('https://www.thegoodguys.com.au/gts', 'The Good Guys', a.group_id);
    const c = add('https://www.officeworks.com.au/shop/officeworks/p/gts', 'Officeworks', a.group_id);
    const ok = (priceCents: number, stock: 'in_stock' | 'out_of_stock' = 'in_stock'): CheckOutcome => ({ status: 'ok', durationMs: 1, result: { ok: true, extractor: 'x', store: 'x', version: '1', sources: {}, product: { priceCents, stock } } });
    const at = (id: number, n: number, o: CheckOutcome) => recordCheck(repo, cfg, id, o, 'schedule', day(n), day(n));
    at(a.id, 90, ok(15900)); at(a.id, 40, ok(14900)); at(a.id, 12, ok(12900));
    at(b.id, 80, ok(16900)); at(b.id, 30, ok(15500)); at(b.id, 20, ok(15500, 'out_of_stock')); at(b.id, 10, ok(13900));
    at(c.id, 60, ok(15900)); at(c.id, 25, ok(15400));

    const page = await ctx.newPage();
    await page.goto(ext(`history.html?group=${a.group_id}&item=${a.id}&range=60`));
    await page.waitForSelector('canvas');
    expect(await page.textContent('.summary')).toMatch(/Lowest now: \$129 at JB Hi-Fi · Lowest in the last 60 days: \$129 at JB Hi-Fi/);
    expect(await page.locator('.legend button').allTextContents()).toEqual(['JB Hi-Fi$129', 'The Good Guys$139', 'Officeworks$154']);

    // Hover a day where all three have prices: tooltip lists cheapest first + footer.
    const box = (await page.locator('canvas').boundingBox())!;
    const hover = async (fx: number) => {
      await page.mouse.move(box.x + box.width * fx - 20, box.y + box.height / 2);
      await page.mouse.move(box.x + box.width * fx, box.y + box.height / 2, { steps: 4 });
      await page.waitForTimeout(100);
      return page.evaluate(() => {
        const t = (window as any).__pricewatchChart.tooltip;
        return { opacity: t.opacity, title: t.title, body: t.body.map((b: any) => b.lines.join('')), footer: t.footer };
      });
    };
    const tip = await hover(0.8);
    expect(tip.opacity).toBe(1);
    expect(tip.body).toEqual([' JB Hi-Fi: $129', ' The Good Guys: $139', ' Officeworks: $154']);
    expect(tip.footer).toEqual(['Cheapest: JB Hi-Fi (save $25 vs dearest)']);

    // Price patterns: one block per store; only fully tracked windows (78 days → no 90-day row).
    await expect.poll(() => page.locator('.stats-store').count()).toBe(3);
    const jbStats = page.locator('.stats-store').first();
    expect(await jbStats.locator('h3').textContent()).toBe('JB Hi-FiLowest since tracking began (78 days)');
    expect(await jbStats.locator('p').textContent()).toMatch(/^Tracked 78 days \(since .+\) · \$129 since .+ · never this low before$/);
    expect(await jbStats.locator('tbody tr').allTextContents()).toEqual(['Last 30 days$129$149$159', 'Since tracking began$129$159$159']); // $159 for 50 of 78 days
    // The Good Guys' $155 out-of-stock stretch doesn't count, so its typical is $155 only from in-stock time.
    expect(await page.locator('.stats-store').nth(1).locator('tbody tr').last().textContent()).toBe('Since tracking began$139$169$169');
    // During The Good Guys' out-of-stock gap it's left out of the tooltip.
    const gap = await hover(0.68);
    expect(gap.body.some((l: string) => l.includes('Good Guys'))).toBe(false);
    await page.screenshot({ path: `${SHOTS}/history-light.png` });

    await page.click('.legend button >> nth=1');
    expect(await page.getAttribute('.legend button >> nth=1', 'aria-pressed')).toBe('false');
    await page.screenshot({ path: `${SHOTS}/history-hidden.png` });
    await page.click('.legend button >> nth=1');

    await page.click('.range button >> text=All');
    await page.waitForSelector('canvas');
    expect(await page.textContent('details summary')).toMatch(/Price changes table \(9\)/);

    expect(await page.textContent('.summary')).toMatch(/Lowest ever: \$129/);
    await page.emulateMedia({ colorScheme: 'dark' });
    await hover(0.9);
    await page.screenshot({ path: `${SHOTS}/history-dark.png` });
    await page.close();
  });
});

describe('updates and server notices', () => {
  const builtBuild = () => JSON.parse(readFileSync(`${EXT}/build.json`, 'utf8')).build as string;
  const VERSION = JSON.parse(readFileSync(`${EXT}/manifest.json`, 'utf8')).version as string;

  test('popup: unwell, failed backup and out-of-date notices; none when all is well', async () => {
    // The server has a newer build, from 2 hours ago: the updater should have caught up.
    writeFileSync(join(packDir, 'build.json'), JSON.stringify({ build: 'newer-build', version: '0.2.1', builtAt: new Date(Date.now() - 2 * 3_600_000).toISOString(), sha256: 'x', size: 1 }));
    health = { unwell: true, since: new Date().toISOString(), reasons: ['failing'], details: ['16 of the last 20 checks failed (timeout), at 4 stores.'], checkedAt: new Date().toISOString() };
    backup = { ...backup, error: { at: new Date().toISOString(), error: "can't write to /backups: permission denied" } };
    const popup = await popupFor('https://news.example.com/2026/budget');
    await popup.waitForSelector('.server-notices .notice.health');
    expect(await popup.textContent('.notice.health')).toBe('pricewatch is unwell16 of the last 20 checks failed (timeout), at 4 stores.Alerts about single listings are held until checks work again.');
    expect(await popup.textContent('.notice.backup')).toContain("The last backup failed. can't write to /backups");
    expect(await popup.textContent('.notice.update')).toContain('This extension is out of date (server has 0.2.1)');
    expect(await popup.textContent('.notice.update code')).toBe(`curl -fsS ${base}/extension/install.sh | sh`);
    await popup.screenshot({ path: `${SHOTS}/popup-notices.png` });

    // A newer build from 10 minutes ago: the updater has time yet. All well: nothing shown.
    writeFileSync(join(packDir, 'build.json'), JSON.stringify({ build: 'newer-build', version: '0.2.1', builtAt: new Date(Date.now() - 600_000).toISOString(), sha256: 'x', size: 1 }));
    health = { unwell: false, since: null, reasons: [], details: [], checkedAt: null };
    backup = { ...backup, error: null };
    await popup.reload();
    await popup.waitForSelector('li.item, .empty, .notice');
    await popup.waitForTimeout(300);
    expect(await popup.locator('.server-notices .notice').count()).toBe(0);
    // Options' "Check for an update now" only reloads from disk: it says the server
    // has something newer and that the updater fetches it (or run it now).
    const opts = await ctx.newPage();
    await opts.goto(ext('options.html'));
    await opts.click('#check-update');
    await opts.waitForSelector('#update-result .notice');
    expect(await opts.textContent('#update-result')).toBe('The server has a newer build (0.2.1 · newer-build), but this computer’s updater hasn’t fetched it yet (it checks every 15 minutes). To get it now, run pricewatch-extension-update in a terminal, then press this again.');
    await opts.close();
    // Same build as this extension: never "out of date".
    writeFileSync(join(packDir, 'build.json'), JSON.stringify({ build: builtBuild(), version: '0.2.0', builtAt: '2020-01-01T00:00:00Z', sha256: 'x', size: 1 }));
    await popup.reload();
    await popup.waitForTimeout(500);
    expect(await popup.locator('.notice.update').count()).toBe(0);
    await popup.close();
  });

  test('a new build put on disk (as the updater does) makes the extension reload into it', async () => {
    // Its own copy of the unpacked folder, in its own browser profile.
    const dir = mkdtempSync(join(tmpdir(), 'pw-ext-copy-'));
    cpSync(EXT, dir, { recursive: true });
    // Developer mode on, as in Brave (Load unpacked needs it). With it off, Chromium
    // turns a reloaded unpacked extension off ("can't verify where it comes from").
    const profile = mkdtempSync(join(tmpdir(), 'pw-profile-'));
    mkdirSync(join(profile, 'Default'));
    writeFileSync(join(profile, 'Default', 'Preferences'), JSON.stringify({ extensions: { ui: { developer_mode: true } } }));
    const own = await chromium.launchPersistentContext(profile, { channel: 'chromium', args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`] });
    try {
      const old = builtBuild();
      const opts = await own.newPage();
      await opts.goto(ext('options.html'));
      expect(await opts.textContent('#this-build')).toBe(`This extension: ${VERSION} · build ${old}`);
      // Nothing new on disk: no reload.
      await opts.click('#check-update');
      await opts.waitForSelector('#update-result .notice');
      expect(await opts.textContent('#update-result')).toMatch(/^Nothing new on disk/); // no server set up in this profile

      // The updater swaps in build "b-next": build.json and the code that carries the id.
      for (const f of ['build.json', ...readdirSync(join(dir, 'assets')).map((a) => `assets/${a}`), 'background.js']) {
        const p = join(dir, f);
        try { writeFileSync(p, readFileSync(p, 'utf8').replaceAll(old, 'b-next')); } catch { /* not text */ }
      }
      // Ask the background worker (still the old code in memory): it sees the new
      // build on disk and reloads. (A newly opened page would load the new files
      // anyway; only the worker shows the reload happened.)
      const ask = async () => {
        const p = await own.newPage();
        try { await p.goto(ext('options.html')); return await p.evaluate(() => chrome.runtime.sendMessage({ type: 'check-build' })); } catch { return null; } finally { await p.close().catch(() => {}); }
      };
      expect(await ask()).toEqual({ running: old, onDisk: 'b-next', reloading: true });
      await expect.poll(ask, { timeout: 15_000 }).toEqual({ running: 'b-next', onDisk: 'b-next', reloading: false });
    } finally { await own.close(); }
  });
});

describe('prices from your browsing', () => {
  const MIN = 60_000;
  const onExtPage = async <T>(fn: () => Promise<T>) => {
    const p = await ctx.newPage();
    try { await p.goto(ext('options.html')); return await p.evaluate(fn); } finally { await p.close(); }
  };
  const browseRows = (id: number) => repo.history(id).filter((r) => r.source === 'browse').map((r) => r.price_cents);

  test('opening a tracked page reads it and sends the price; not again within 10 minutes; other pages are left alone', async () => {
    await onExtPage(() => chrome.storage.local.set({ browseUpdates: true }));
    // Tracked browse-only at $399, last seen 11 minutes ago.
    const id = repo.createItem({ url: KOGAN, store: 'Kogan', domain: 'kogan.com', title: 'Kogan 50" 4K TV', browseOnly: true, seen: { priceCents: 39900, stock: 'in_stock' } }, new Date(Date.now() - 11 * MIN)).id;
    expect(await onExtPage(() => chrome.runtime.sendMessage({ type: 'watch-refresh' }))).toMatchObject({ items: expect.any(Number) });
    sentAlerts.length = 0;

    const shop = await ctx.newPage();
    // As from a search result: the store's own parameters, no trailing slash.
    await shop.goto(KOGAN.replace(/\/$/, '') + '?_trkparms=amclksrc%3DITM&utm_source=newsletter#reviews');
    await expect.poll(() => browseRows(id), { timeout: 10_000 }).toEqual([39900, 34900]);
    expect(repo.item(id)).toMatchObject({ price_cents: 34900, browse_only: 1 });
    expect(sentAlerts.map((a) => a.title)).toEqual(['Big price drop: Kogan 50" 4K TV']);
    expect(sentAlerts[0]!.message).toContain('Seen while you were on the page.');

    // Reloaded straight away: not read again.
    await shop.reload();
    await shop.goto('https://news.example.com/2026/budget'); // not a tracked page
    await shop.waitForTimeout(1500);
    expect(browseRows(id)).toEqual([39900, 34900]);
    const recent = await onExtPage(() => chrome.storage.local.get('recent').then((r) => r.recent as { url: string; outcome: string }[]));
    expect(recent.map((r) => [new URL(r.url).pathname, r.outcome])).toEqual([['/au/buy/kogan-50-4k-tv', 'recorded']]); // nothing while it was off

    // Options: the store, allowed (this test build has every site), and the reading.
    const opts = await ctx.newPage();
    await opts.goto(ext('options.html'));
    await opts.waitForSelector('#browsing li[data-domain="kogan.com"]');
    expect(await opts.textContent('#browsing li[data-domain="kogan.com"]')).toBe('Kogan (only from your visits)Allowed Stop');
    expect(await opts.isChecked('#browse-updates')).toBe(true);
    expect(await opts.textContent('#browsing ul.recent')).toMatch(/kogan\.com · new price or stock · \$349 · alert: big_drop/);
    await opts.screenshot({ path: `${SHOTS}/options-browsing.png`, fullPage: true });
    // The popup on that listing: "updates on visits", no "Check now".
    const popup = await popupFor(KOGAN);
    await popup.click(`li.item[data-item="${id}"] .item-row`);
    expect(await popup.textContent(`li.item[data-item="${id}"] .badge.browse`)).toBe('Updates on visits');
    expect(await popup.textContent(`li.item[data-item="${id}"] .when`)).toMatch(/^Updated when you visit · last seen (just now|1 min ago)$/);
    expect(await popup.isHidden(`li.item[data-item="${id}"] .actions button:has-text("Check now")`)).toBe(true);
    await popup.screenshot({ path: `${SHOTS}/popup-browse-only.png` });
    await Promise.all([shop.close(), opts.close(), popup.close()]);
  });

  test('tracking a page at a store that blocks the server: browse-only, and says why', async () => {
    const popup = await popupFor(KOGAN2);
    await popup.click('#track');
    await popup.waitForSelector('form.confirm');
    expect(await popup.isChecked('#browse-only')).toBe(true);
    expect(await popup.textContent('.browse-note')).toBe('Kogan blocks pricewatch’s server, so its price can only update when you open this page in Brave.');
    await popup.screenshot({ path: `${SHOTS}/popup-track-browse-only.png` });
    await popup.click('form.confirm button[type=submit]');
    await popup.waitForSelector('#tracking');
    expect(await popup.textContent('#tracking')).toBe('Tracking. Its price updates whenever you open this page.'); // allowed already: no ask
    const k2 = repo.itemByUrl(KOGAN2)!;
    expect({ b: k2.browse_only, s: k2.store, p: k2.price_cents, st: k2.stock }).toEqual({ b: 1, s: 'Kogan', p: 59900, st: 'in_stock' });
    await popup.close();
  });

  test('without permission for the store, its pages are not read (only the server is allowed)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pw-ext-noperm-'));
    cpSync(EXT, dir, { recursive: true });
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    m.host_permissions = ['http://127.0.0.1/*'];
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m));
    const own = await chromium.launchPersistentContext('', { channel: 'chromium', args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`] });
    await own.route(/^https:\/\/www\.kogan\.com\//, (r) => r.fulfill({ body: PAGES[KOGAN]!, contentType: 'text/html' }));
    try {
      repo.db.prepare('UPDATE items SET last_seen_at = ? WHERE url = ?').run(new Date(Date.now() - 11 * MIN).toISOString(), KOGAN);
      const id = repo.itemByUrl(KOGAN)!.id;
      const before = browseRows(id);
      const p = await own.newPage();
      await p.goto(ext('options.html'));
      await p.evaluate(([u, k]) => chrome.storage.local.set({ serverUrl: u, apiKey: k }), [base, KEY]);
      // It reaches the server and knows the page is tracked...
      expect(await p.evaluate(() => chrome.runtime.sendMessage({ type: 'watch-refresh' }))).toMatchObject({ items: expect.any(Number) });
      expect(await p.evaluate(() => chrome.storage.local.get('watch').then((w) => (w.watch as { items: { url: string }[] }).items.map((i) => i.url)))).toContain(KOGAN);
      // ...and Options says Kogan isn't allowed.
      await p.reload();
      await p.waitForSelector('#browsing li[data-domain="kogan.com"]');
      expect(await p.textContent('#browsing li[data-domain="kogan.com"]')).toContain('Not allowed');
      expect(await p.textContent('#allow-all')).toMatch(/^Let pricewatch read prices on the/);
      // ...but can't see or read Kogan pages.
      const shop = await own.newPage();
      await shop.goto(KOGAN);
      await shop.waitForTimeout(2500);
      expect(browseRows(id)).toEqual(before);
    } finally { await own.close(); }
  });
});
