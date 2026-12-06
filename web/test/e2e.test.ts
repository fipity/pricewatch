import { mkdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { buildApp } from '../../server/src/api.ts';
import { loadConfig } from '../../server/src/config.ts';
import { openDb } from '../../server/src/db.ts';
import { Repo } from '../../server/src/repo.ts';
import { Scheduler } from '../../server/src/scheduler.ts';
import { Alerter, type Alert } from '../../server/src/alerts.ts';
import { Finder } from '../../server/src/finder.ts';
import { Watchdog } from '../../server/src/watchdog.ts';
import { Backups } from '../../server/src/backups.ts';
import { WeeklySummary } from '../../server/src/summary.ts';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordCheck } from '../../server/src/record.ts';
import type { CheckOutcome, SearchCheck } from '../../server/src/checker/types.ts';

// The built dashboard (web/dist) served by a real pricewatch server on an
// in-memory database, in Chromium at phone and desktop sizes. Store pages are
// faked at the checker: the server's own extraction is tested elsewhere.
const KEY = 'web-e2e-key-0123456789abcdef';
const SHOTS = `${import.meta.dirname}/.shots`;
const silent = { info() {}, warn() {}, error() {}, debug() {}, child() { return silent; } } as any;
const cfg = loadConfig({ API_KEY: KEY, DB_PATH: ':memory:', CHECK_JITTER_MINUTES: '0', SALES: 'off', WEB_DIR: `${import.meta.dirname}/../dist` });

const ok = (priceCents: number, extra: object = {}, stock: 'in_stock' | 'out_of_stock' = 'in_stock'): CheckOutcome =>
  ({ status: 'ok', httpStatus: 200, durationMs: 5, result: { ok: true, extractor: 'test', store: 'Scorptec', version: '2', sources: {}, product: { priceCents, stock, ...extra } } });
const PAGES: Record<string, () => CheckOutcome> = {
  'https://www.scorptec.com.au/product/networking/switches/114545-usw-flex-2.5g-5': () => ok(9700, {
    title: 'Ubiquiti UniFi Flex Mini 5 Port 2.5Gbe Switch', wasPriceCents: 10900, canonicalUrl: 'https://www.scorptec.com.au/product/networking/switches/114545-usw-flex-2.5g-5', mpn: 'USW-Flex-2.5G-5',
  }),
  'https://www.harveynorman.com.au/some-tv.html': () => ({ status: 'blocked', httpStatus: 403, durationMs: 5, error: 'blocked (HTTP 403: )' }),
  // Other stores' listings of the monitor, for "find at other stores".
  'https://www.umart.com.au/product/samsung-s70h-ls27h700eaexxy-95383': () => ok(34900, { title: 'Samsung ViewFinity S7 S70H 27in 4K UHD IPS Monitor (LS27H700EAEXXY)', mpn: 'LS27H700EAEXXY', brand: 'Samsung' }),
  'https://www.scorptec.com.au/product/monitors/4k/120001-ls27h700eaexxy': () => ok(27900, { title: 'Samsung ViewFinity S7 S70H 27" 4K UHD Monitor', brand: 'Samsung' }),
};
const UMART = 'https://www.umart.com.au/product/samsung-s70h-ls27h700eaexxy-95383';
const SCORPTEC = 'https://www.scorptec.com.au/product/monitors/4k/120001-ls27h700eaexxy';
const searchResults = (...results: { url: string; title: string; priceCents?: number }[]): SearchCheck =>
  ({ status: 'ok', httpStatus: 200, durationMs: 5, outcome: { ok: results.length > 0, extractor: 'x', store: 'x', landedOnProduct: false, results } });
/** Store search pages by host: Umart and Scorptec have the monitor, JB blocks, the rest find nothing. */
const SEARCH: Record<string, SearchCheck> = {
  'www.umart.com.au': searchResults({ url: UMART, title: 'Samsung ViewFinity S7 S70H 27in 4K UHD IPS Monitor (LS27H700EAEXXY)', priceCents: 34900 }),
  'www.scorptec.com.au': searchResults({ url: SCORPTEC, title: 'Samsung ViewFinity S7 S70H 27" 4K UHD Monitor', priceCents: 27900 }, { url: 'https://www.scorptec.com.au/product/monitors/4k/1-other', title: 'LG UltraFine 27in 4K' }),
  'www.jbhifi.com.au': { status: 'blocked', httpStatus: 403, durationMs: 5, error: 'blocked' },
};

let repo: Repo;
let server: ReturnType<typeof buildApp>;
let base: string;
let browser: Browser;
let watchdog: Watchdog;
const backupDir = mkdtempSync(join(tmpdir(), 'pw-e2e-backups-'));
const sent: Alert[] = [];

beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  repo = new Repo(openDb(':memory:'));
  const check = async (url: string) => (PAGES[url] ?? (() => ok(9500)))();
  const alerter = new Alerter(repo, cfg, async (a) => { sent.push(a); }, silent);
  const scheduler = new Scheduler(repo, cfg, check, silent, (ev) => alerter.onCheck(ev).then(() => {}));
  // Finds get their own slots with no gap between hits, so the test doesn't wait a minute per store.
  const findSlots = new Scheduler(repo, { ...cfg, DOMAIN_GAP_SECONDS: 0 }, check, silent);
  const finder = new Finder({
    repo, cfg, log: silent, pollMs: 20, alerter: () => alerter, acquire: (d) => findSlots.tryAcquire(d), check,
    search: async (url) => SEARCH[new URL(url).host] ?? searchResults(),
  });
  watchdog = new Watchdog(repo, cfg, () => ({ lastError: null, lastOkAt: null }), (a) => alerter.sendNow(a), silent);
  alerter.setHoldBroken(() => watchdog.holdBroken());
  const backups = new Backups(repo, { ...cfg, BACKUP_DIR: backupDir }, (a) => alerter.sendNow(a), silent);
  const summary = new WeeklySummary(repo, cfg, { health: () => watchdog.state(), backup: () => backups.status() }, (a) => alerter.sendNow(a), silent);
  server = buildApp({ cfg, repo, scheduler: () => scheduler, alerter: () => alerter, finder: () => finder, watchdog: () => watchdog, backups: () => backups, summary: () => summary });
  await server.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
});
afterAll(async () => { await browser?.close(); await server?.close(); });

/** A page that fails the test on any console error (CSP violations included). */
async function open(ctx: BrowserContext, path = '/'): Promise<Page> {
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/401|Unauthorized/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  (page as any).errors = errors;
  await page.goto(base + path);
  return page;
}
const noErrors = (p: Page) => expect((p as any).errors).toEqual([]);
const phone = () => browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const desktop = () => browser.newContext({ viewport: { width: 1200, height: 900 } });
async function signIn(page: Page) {
  await page.fill('input[type=password]', KEY);
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector('header.top');
}

describe('web dashboard', () => {
  test('home-screen app: manifest and icons served, and Chromium says it can be installed', async () => {
    const res = await fetch(`${base}/manifest.webmanifest`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/manifest\+json/);
    const m = await res.json();
    expect(m).toMatchObject({ name: 'pricewatch', short_name: 'pricewatch', start_url: '/', scope: '/', display: 'standalone' });
    // Every icon is there, and PNGs really are the size they claim (width and height from the IHDR chunk).
    for (const icon of m.icons) {
      const r = await fetch(base + icon.src);
      expect(r.status, icon.src).toBe(200);
      if (icon.type !== 'image/png') continue;
      const b = Buffer.from(await r.arrayBuffer());
      expect(b.subarray(1, 4).toString()).toBe('PNG');
      expect(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`).toBe(icon.sizes);
    }
    expect(m.icons.map((i: any) => `${i.sizes} ${i.purpose}`)).toEqual(expect.arrayContaining(['192x192 any', '512x512 any', '512x512 maskable']));
    expect((await fetch(`${base}/apple-touch-icon.png`)).status).toBe(200);

    // Chromium's own verdict. Only full Chromium (not the headless shell) judges
    // installability, and not in an incognito context: hence a persistent profile.
    // http://127.0.0.1 counts as secure, like the Tailscale https address.
    const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'pw-profile-')), { channel: 'chromium', viewport: { width: 390, height: 844 } });
    const verdict = async (page: Page) => (await (await ctx.newCDPSession(page)).send('Page.getInstallabilityErrors')).installabilityErrors.map((e) => e.errorId);
    // The check can fail: a page without a manifest isn't installable.
    const bare = await ctx.newPage();
    await bare.route(`${base}/bare`, (r) => r.fulfill({ body: '<html><head><title>x</title></head><body>x</body></html>', contentType: 'text/html' }));
    await bare.goto(`${base}/bare`);
    expect(await verdict(bare)).toContain('no-manifest');
    for (const path of ['/', '/history.html']) {
      const page = await open(ctx, path);
      expect(await page.getAttribute('link[rel=manifest]', 'href')).toBe('/manifest.webmanifest');
      expect(await page.locator('meta[name=theme-color]').count()).toBe(2);
      expect((await (await ctx.newCDPSession(page)).send('Page.getAppManifest')).errors).toEqual([]);
      expect(await verdict(page)).toEqual([]);
      noErrors(page);
    }
    await ctx.close();
  });

  test('security headers on the page', async () => {
    const res = await fetch(base + '/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toMatch(/script-src 'self'.*connect-src 'self'/);
  });

  test('phone: sign in, add by URL (with a target), check now, pause, history, search, delete', async () => {
    const ctx = await phone();
    const page = await open(ctx);
    // Wrong key first.
    await page.fill('input[type=password]', 'nope-nope-nope-nope');
    await page.click('button:has-text("Sign in")');
    await page.waitForSelector('.notice.error');
    expect(await page.textContent('.notice.error')).toContain('That key isn’t right');
    await page.screenshot({ path: `${SHOTS}/web-login.png` });
    await signIn(page);
    expect(await page.textContent('li.empty')).toContain('Nothing tracked yet');

    // A store that blocks the server: explained, nothing to confirm.
    await page.click('nav.tabs a:has-text("Add")');
    await page.fill('input[type=url]', 'https://www.harveynorman.com.au/some-tv.html');
    await page.click('button:has-text("Read page")');
    await page.waitForSelector('.add-result .notice.error');
    expect(await page.textContent('.add-result')).toContain('Harvey Norman blocks pricewatch’s server, but you can still track it');

    // A real product: confirm form with price, was price, store.
    await page.fill('input[type=url]', 'https://www.scorptec.com.au/product/networking/switches/114545-usw-flex-2.5g-5?utm_source=share');
    await page.click('button:has-text("Read page")');
    await page.waitForSelector('form.confirm');
    expect(await page.textContent('.confirm-head')).toMatch(/\$97.*\$109.*In stock.*Scorptec/);
    expect(await page.inputValue('form.confirm input[aria-label="Name"]')).toBe('Ubiquiti UniFi Flex Mini 5 Port 2.5Gbe Switch');
    await page.fill('form.confirm input[aria-label="Target price ($)"]', '90');
    await page.screenshot({ path: `${SHOTS}/web-add.png`, fullPage: true });
    await page.click('button:has-text("Track it")');
    await page.waitForSelector('li.listing.open');
    const item = repo.items()[0]!;
    expect(item).toMatchObject({ url: 'https://www.scorptec.com.au/product/networking/switches/114545-usw-flex-2.5g-5', store: 'Scorptec', target_price_cents: 9000, mpn: 'USW-Flex-2.5G-5' });

    // Check now → $97; the $90 target isn't reached. Then raise the target over it.
    await page.click('li.listing.open button:has-text("Check now")');
    await page.waitForSelector('li.listing.open .notice.ok >> text=Checked: $97');
    expect(await page.textContent('li.listing.open .badge.target')).toBe('Target $90');
    await page.fill('li.listing.open input[aria-label="Target price ($)"]', '98');
    await page.press('li.listing.open input[aria-label="Target price ($)"]', 'Tab');
    await page.waitForSelector('li.listing.open .badge.target.hit');
    await expect.poll(() => sent.map((a) => a.kind)).toContain('target');

    // Pause and resume.
    await page.click('li.listing.open button:has-text("Pause checks")');
    await page.waitForSelector('li.listing.open .badge >> text=Paused');
    expect(repo.item(item.id)!.paused).toBe(1);
    await page.click('li.listing.open button:has-text("Resume checks")');
    await expect.poll(() => repo.item(item.id)!.paused).toBe(0);
    await page.screenshot({ path: `${SHOTS}/web-phone-list.png`, fullPage: true });

    // History page (the extension's, same origin) and back.
    await page.click('li.listing.open a:has-text("History")');
    await page.waitForSelector('h1');
    expect(await page.textContent('h1')).toBe('Ubiquiti UniFi Flex Mini 5 Port 2.5Gbe Switch');
    await page.click('a:has-text("All products")');
    await page.waitForSelector('ul.products');

    // Search.
    await page.fill('input[type=search]', 'nothing like this');
    await page.waitForSelector('li.empty >> text=Nothing matches');
    await page.fill('input[type=search]', 'unifi');
    await page.waitForSelector('li.product');

    // Delete.
    await page.click('li.listing .listing-row');
    await page.click('li.listing.open button:has-text("Delete")');
    await page.click('li.listing.open button:has-text("Really delete?")');
    await expect.poll(() => repo.items().length).toBe(0);
    noErrors(page);
    await ctx.close();
  });

  test('desktop: products from several stores, stats, alerts tab, sign out', async () => {
    const day = (n: number) => new Date(Date.now() - n * 86_400_000);
    const mk = (url: string, store: string, title: string, groupId?: number) => repo.createItem({ url, store, domain: new URL(url).hostname.replace(/^www\./, ''), title, groupId }, day(40));
    const a = mk('https://www.jbhifi.com.au/products/gts', 'JB Hi-Fi', 'Google TV Streamer 4K');
    const b = mk('https://www.thegoodguys.com.au/gts', 'The Good Guys', 'Google TV Streamer 4K', a.group_id);
    const c = mk('https://www.centrecom.com.au/samsung-s70h', 'Centre Com', 'Samsung ViewFinity S7 S70H 27" 4K Monitor');
    const at = (id: number, n: number, o: CheckOutcome) => recordCheck(repo, cfg, id, o, 'schedule', day(n), day(n));
    at(a.id, 40, ok(21900)); at(a.id, 20, ok(18900)); at(a.id, 2, ok(15900)); at(a.id, 0, ok(15900));
    at(b.id, 38, ok(21900)); at(b.id, 10, ok(16900)); at(b.id, 0, ok(16900));
    at(c.id, 39, ok(34900)); at(c.id, 15, ok(26900, {}, 'out_of_stock')); at(c.id, 5, ok(26900)); at(c.id, 0, ok(26900));
    repo.updateItem(a.id, { target_price_cents: 16000 });
    await server.inject({ method: 'POST', url: '/api/alerts/test', headers: { authorization: `Bearer ${KEY}` } });

    const ctx = await desktop();
    const page = await open(ctx);
    await signIn(page);
    expect(await page.locator('li.product').count()).toBe(2);
    const gts = page.locator('li.product', { hasText: 'Google TV Streamer' });
    expect(await gts.locator('.product-head .meta').textContent()).toBe('from $159 at JB Hi-Fi· 2 storesEdit productFind at other stores');
    expect(await gts.locator('li.listing').first().textContent()).toMatch(/^JB Hi-Fi\$159In stockAt target \$160Delivery worked out at checkoutCheapestLowest since tracking began \(40 days\)/);
    await gts.locator('li.listing').first().locator('.listing-row').click();
    expect(await page.textContent('li.listing.open .stats')).toBe('Lowest since tracking began (40 days). Low (30 d) $159 · typical $189 · this price 2 days');
    await page.screenshot({ path: `${SHOTS}/web-desktop.png`, fullPage: true });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: `${SHOTS}/web-desktop-dark.png`, fullPage: true });
    await page.emulateMedia({ colorScheme: 'light' });

    await page.click('nav.tabs a:has-text("Alerts")');
    await page.waitForSelector('ul.alert-list li');
    expect(await page.textContent('ul.alert-list li')).toContain('pricewatch test');

    await page.click('button:has-text("Sign out")');
    await page.waitForSelector('form.login');
    expect(await page.evaluate(() => localStorage.getItem('pricewatch.apiKey'))).toBeNull();
    // Signed out, a history link goes to sign in.
    await page.goto(`${base}/history.html?group=${a.group_id}`);
    await page.waitForSelector('form.login');
    noErrors(page);
    await ctx.close();
  });

  test('phone: separate, combine, rename and merge products', async () => {
    // Uses the desktop test's products: Google TV Streamer (JB Hi-Fi + The Good Guys) and a monitor (Centre Com).
    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    const products = () => page.locator('li.product').count();
    const storesOf = (name: string) => page.locator('li.product', { hasText: name }).locator('li.listing .store').allTextContents();
    expect(await products()).toBe(2);
    expect(await page.textContent('nav.tabs a[aria-current=page]')).toBe('Products (2)');

    // Separate The Good Guys into its own product…
    await page.click('li.listing:has-text("The Good Guys") .listing-row');
    await page.click('li.listing.open button:has-text("Separate")');
    await expect.poll(products).toBe(3);
    expect(repo.groups().length).toBe(3);

    // …and put it back: a lone store says "Same product as" and needs the confirm button.
    const pick = page.locator('li.listing.open .grouping select');
    expect(await page.locator('li.listing.open .grouping button:has-text("Combine")').isDisabled()).toBe(true);
    await pick.selectOption({ label: 'Google TV Streamer 4K (JB Hi-Fi)' });
    await page.click('li.listing.open .grouping button:has-text("Combine")');
    await expect.poll(products).toBe(2);
    expect(await storesOf('Google TV Streamer')).toEqual(['JB Hi-Fi', 'The Good Guys']);

    // Rename the product.
    const gts = page.locator('li.product', { hasText: 'Google TV Streamer' });
    await gts.locator('button:has-text("Edit product")').click();
    await page.fill('.group-panel input[aria-label="Product name"]', 'Google TV Streamer 4K (Hazel)');
    await page.click('.group-panel button:has-text("Rename")');
    await page.waitForSelector('li.product h2 >> text=Google TV Streamer 4K (Hazel)');

    // Merge the monitor into it (not the same product, but that's the user's call), then separate it again.
    await page.locator('.group-panel select').selectOption({ label: 'Samsung ViewFinity S7 S70H 27" 4K Monitor (Centre Com)' });
    await page.screenshot({ path: `${SHOTS}/web-group-panel.png`, fullPage: true });
    // Nothing on the page is wider than the phone.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.click('.group-panel button:has-text("Merge")');
    await expect.poll(products).toBe(1);
    expect(await storesOf('Hazel')).toHaveLength(3);
    await page.click('li.listing:has-text("Centre Com") .listing-row');
    await page.click('li.listing.open button:has-text("Separate")');
    await expect.poll(products).toBe(2);
    expect(await page.locator('li.product h2').allTextContents()).toContain('Samsung ViewFinity S7 S70H 27" 4K Monitor');
    noErrors(page);
    await ctx.close();
  });

  test('phone: compare products on one chart, in prices or % change', async () => {
    // After the grouping test: Google TV Streamer (JB Hi-Fi + The Good Guys) and the monitor (Centre Com).
    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    await page.click('nav.tabs a:has-text("Compare")');
    const go = page.locator('.compare-go a.button');
    expect(await go.getAttribute('aria-disabled')).toBe('true');
    await page.check('input[aria-label="Google TV Streamer 4K (Hazel)"]');
    await page.getByRole('checkbox', { name: 'Samsung ViewFinity' }).check();
    expect(await page.textContent('.compare-go .muted')).toBe('3 of 8 lines');
    await page.screenshot({ path: `${SHOTS}/web-compare.png`, fullPage: true });
    await go.click();

    await page.waitForFunction(() => (window as any).__pricewatchChart);
    const sets = (): Promise<{ label: string; last: number }[]> => page.evaluate(() => (window as any).__pricewatchChart.data.datasets.map((d: any) => ({ label: d.label, last: d.data[d.data.length - 1] })));
    expect(await page.textContent('h1')).toBe('Comparing 2 products');
    expect(await sets()).toEqual([
      { label: 'Google TV Streamer 4K (Hazel) · JB Hi-Fi', last: 159 },
      { label: 'Google TV Streamer 4K (Hazel) · The Good Guys', last: 169 },
      { label: 'Samsung ViewFinity S7 S70H 27" 4K Monitor', last: 269 },
    ]);
    // % change from each line's first price in range: $219 → $159, $219 → $169, $349 → $269.
    await page.click('.scale button:has-text("% change")');
    await page.waitForFunction(() => (window as any).__pricewatchChart.options.scales.y.ticks.callback(-20) === '−20%');
    const pcts = (await sets()).map((d) => Math.round(d.last * 10) / 10);
    expect(pcts).toEqual([-27.4, -22.8, -22.9]);
    expect(page.url()).toContain('scale=pct');
    await page.screenshot({ path: `${SHOTS}/web-compare-chart.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // Back to the Compare tab, selection kept.
    await page.click('a:has-text("← Compare")');
    await page.waitForSelector('.compare-list');
    expect(await page.isChecked('input[aria-label="Google TV Streamer 4K (Hazel)"]')).toBe(true);
    noErrors(page);
    await ctx.close();
  });

  test('phone: find the monitor at other stores, tick one, track it', async () => {
    // After the compare test: the monitor is tracked at Centre Com only.
    const mon = repo.items().find((i) => i.store === 'Centre Com')!;
    repo.db.prepare("UPDATE groups SET mpn = 'LS27H700EAEXXY' WHERE id = ?").run(mon.group_id);
    repo.db.prepare("UPDATE items SET brand = 'Samsung' WHERE id = ?").run(mon.id);
    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    const card = page.locator('li.product', { hasText: 'Samsung ViewFinity' });
    await card.locator('a:has-text("Find at other stores")').click();

    // Store picker: Centre Com is already tracked; sections tick and clear together.
    await page.waitForSelector('form.find-start');
    expect(await page.isDisabled('input[value=centrecom]')).toBe(true);
    // Opt-in sections (Pets…) start unticked for a monitor, with a note saying why.
    expect(await page.isChecked('input[value=petbarn]')).toBe(false);
    expect(await page.locator('fieldset.store-section', { hasText: 'Pets' }).locator('.opt-in-note').count()).toBe(1);
    const total = await page.locator('input[name=store]:checked:not([disabled])').count();
    expect(await page.textContent('form.find-start button.primary')).toBe(`Search ${total} stores`);
    const outdoor = await page.locator('fieldset.store-section', { hasText: 'Outdoor and sport' }).locator('input[name=store]:checked').count();
    await page.uncheck('input[aria-label="All of Outdoor and sport"]');
    expect(await page.isChecked('input[value=bcf]')).toBe(false);
    expect(await page.textContent('form.find-start button.primary')).toBe(`Search ${total - outdoor} stores`);
    // The estimate follows the ticks (the e2e server's gap is the default 60 s).
    const eta = () => page.textContent('.find-eta');
    expect(await eta()).toMatch(/^Estimated time: about \d+ minutes$/);
    const before = await eta();
    await page.uncheck('input[aria-label="All of Electronics and home"]');
    expect(await eta()).not.toBe(before);
    await page.check('input[aria-label="All of Electronics and home"]');
    expect(await eta()).toBe(before);
    await page.screenshot({ path: `${SHOTS}/web-find-start.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.click('form.find-start button.primary');

    // Results: Umart by model number (strong), Scorptec by name; JB couldn't be searched.
    await page.waitForSelector('.find-status >> text=Searched');
    const rows = page.locator('li.found');
    expect(await rows.count()).toBe(2);
    expect(await rows.nth(0).textContent()).toMatch(/^Umart\$349In stockSame model number/);
    expect(await rows.nth(1).textContent()).toMatch(/^Scorptec\$279In stockSimilar name/);
    await page.click('details.find-stores summary');
    expect(await page.textContent('li.store-line.failed')).toContain('JB Hi-Fi');
    // The fake search pages ignore the query, so the first one (model number) finds them.
    expect(await page.locator('li.store-line.done').allTextContents()).toEqual(['Scorptecfound (searched by model number)', 'Umartfound (searched by model number)']);
    expect(sent.at(-1)).toMatchObject({ kind: 'found', title: 'Found: Samsung ViewFinity S7 S70H 27" 4K Monitor', url: undefined });
    await page.screenshot({ path: `${SHOTS}/web-find-results.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // Nothing is tracked until ticked.
    expect(repo.itemsInGroup(mon.group_id)).toHaveLength(1);
    expect(await page.isDisabled('form.found button.primary')).toBe(true);
    await rows.nth(0).locator('input[type=checkbox]').check();
    await page.click('form.found button:has-text("Track 1 ticked")');
    await page.waitForSelector('.find-view .notice.ok >> text=Added 1 store');
    expect(repo.itemsInGroup(mon.group_id).map((i) => [i.store, i.url])).toEqual([['Centre Com', mon.url], ['Umart', UMART]]);
    expect(await rows.nth(0).locator('input[type=checkbox]').isDisabled()).toBe(true);
    expect(await rows.nth(0).textContent()).toContain('Tracking it for this product.');

    // Back on the list: two stores, and the card links to the rest of the results.
    await page.click('.find-view a:has-text("Back to products")');
    await page.waitForSelector('ul.products');
    expect(await card.locator('li.listing .store').allTextContents()).toEqual(expect.arrayContaining(['Centre Com', 'Umart']));
    expect(await card.locator('a.find-link').textContent()).toBe('Found at other stores (1)');
    noErrors(page);
    await ctx.close();
  });

  test('phone: "unwell" banner, the Server panel, back up now', async () => {
    // A bad night: every listing's checks time out, at 4 stores.
    for (const it of repo.items()) for (let i = 0; i < 4; i++) recordCheck(repo, { ...cfg, RETRY_DELAYS_SECONDS: [] }, it.id, { status: 'timeout', durationMs: 5, error: 'Timeout 45000ms exceeded' }, 'schedule', new Date());
    expect((await watchdog.evaluate()).unwell).toBe(true);
    expect(sent.at(-1)).toMatchObject({ kind: 'unwell', priority: 'high' });

    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    const banner = page.locator('.banner.unwell');
    expect(await banner.textContent()).toMatch(/^pricewatch is unwell since .*checks failed \(timeout\), at 4 stores\.Alerts about single listings are held/);
    await page.screenshot({ path: `${SHOTS}/web-unwell.png`, fullPage: true });

    await page.click('nav.tabs a:has-text("Alerts")');
    await page.waitForSelector('.server-panel');
    expect(await page.textContent('.server-panel')).toContain('Checker: unwell (see above)');
    expect(await page.textContent('.backup-lines')).toMatch(/^Last backup: none yetNext: .* keeps the newest 14/);
    await page.click('.server-panel button:has-text("Back up now")');
    await page.waitForSelector('.server-panel .notice.ok >> text=Saved pricewatch-auto-');
    expect(readdirSync(backupDir)).toHaveLength(1);
    expect(await page.textContent('.backup-lines')).toMatch(/^Last backup: .* KBpricewatch-auto-\d{8}-\d{6}\.db/);
    expect(await page.textContent('ul.alert-list li')).toContain('pricewatch is unwell');
    await page.screenshot({ path: `${SHOTS}/web-server-panel.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    noErrors(page);
    await ctx.close();
  });
  test('phone: price-match hint on the product and the listing, and the policies page', async () => {
    const mk = (url: string, store: string, groupId?: number) => repo.createItem({ url, store, domain: new URL(url).hostname.replace(/^www\./, ''), title: 'Sony WH-1000XM6 Wireless Headphones', gtin: '4548736162624', groupId });
    const ow = mk('https://www.officeworks.com.au/shop/officeworks/p/sony-wh1000xm6', 'Officeworks');
    const jb = mk('https://www.jbhifi.com.au/products/sony-wh-1000xm6', 'JB Hi-Fi', ow.group_id);
    const now = new Date();
    recordCheck(repo, cfg, ow.id, ok(41800), 'schedule', now, now);
    recordCheck(repo, cfg, jb.id, ok(39900), 'schedule', now, now);

    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    const card = page.locator('li.product', { hasText: 'WH-1000XM6' });
    expect(await card.locator('.pm-summary').textContent()).toBe('JB Hi-Fi has it for $399: Officeworks beats that by 5%, about $379.05');
    await card.locator(`li.listing[data-item="${ow.id}"] .listing-row`).click();
    const pm = page.locator('li.listing.open .pm');
    expect(await pm.locator('.pm-text').textContent()).toBe('JB Hi-Fi has it for $399: Officeworks beats that by 5%, about $379.05');
    expect(await pm.locator('.pm-claim').textContent()).toMatch(/1300 633 423/);
    expect(await pm.locator('.pm-source a').getAttribute('href')).toBe('https://www.officeworks.com.au/information/policies/price-beat-guarantee');
    await pm.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/web-price-match-hint.png`, fullPage: true });
    // The cheaper listing says it the other way round.
    await card.locator(`li.listing[data-item="${jb.id}"] .listing-row`).click();
    expect(await page.textContent('li.listing.open .pm-text')).toBe('Officeworks beats this by 5%: show them $399 at JB Hi-Fi, about $379.05');

    await page.click('li.listing.open .pm-all');
    await page.waitForSelector('ul.policies li.policy');
    expect(await page.textContent('li.policy[data-store="officeworks.com.au"] .policy-head')).toBe('OfficeworksBeats by 5%');
    expect(await page.textContent('li.policy[data-store="jbhifi.com.au"] .policy-head')).toBe('JB Hi-FiMay match');
    expect(await page.textContent('li.policy[data-store="harveynorman.com.au"] .policy-head')).toBe('Harvey NormanCouldn’t read');
    expect(await page.textContent('li.policy[data-store="officeworks.com.au"]')).toContain('read 5 Dec 2026');
    await page.screenshot({ path: `${SHOTS}/web-price-match-policies.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    noErrors(page);
    await ctx.close();
  });
  test('phone: automatic re-search can be turned off per product; an automatic find says what it is', async () => {
    const it = repo.createItem({ url: 'https://www.jbhifi.com.au/products/auto-demo', store: 'JB Hi-Fi', domain: 'jbhifi.com.au', title: 'Auto Demo Speaker' });
    recordCheck(repo, cfg, it.id, ok(9900), 'schedule', new Date(), new Date());
    const runId = Number(repo.db.prepare("INSERT INTO find_runs (group_id, status, created_at, started_at, finished_at, auto) VALUES (?, 'done', ?, ?, ?, 1)")
      .run(it.group_id, new Date().toISOString(), new Date().toISOString(), new Date().toISOString()).lastInsertRowid);

    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    const card = page.locator('li.product', { hasText: 'Auto Demo Speaker' });
    await card.locator('button.edit-product').click();
    const field = page.locator('.group-panel .auto-find');
    expect(await field.locator('label').textContent()).toBe('Search other stores again automatically (every 30 days, at night)');
    expect(await field.textContent()).toMatch(/Next: the first night after \d+ \w+\./);
    expect(await field.locator('input').isChecked()).toBe(true);
    await field.locator('input').uncheck();
    await expect.poll(() => repo.group(it.group_id)!.auto_find).toBe(0);
    await page.waitForSelector('.group-panel .auto-find input:not(:checked)');
    await page.screenshot({ path: `${SHOTS}/web-auto-find.png`, fullPage: true });

    await page.goto(`${base}/#/find/${runId}`);
    await page.waitForSelector('.auto-note');
    expect(await page.textContent('.auto-note')).toBe('An automatic search (every 30 days). It only alerts when it finds a listing no earlier search turned up.');
    noErrors(page);
    await ctx.close();
  });
  test('phone: the week page lists drops and links to the listing; the schedule is shown', async () => {
    const day = (n: number) => new Date(Date.now() - n * 86_400_000);
    const it = repo.createItem({ url: 'https://www.jbhifi.com.au/products/week-demo', store: 'JB Hi-Fi', domain: 'jbhifi.com.au', title: 'Week Demo Headphones' }, day(30));
    for (const [d, c] of [[30, 30000], [3, 25000], [0, 25000]] as const) recordCheck(repo, cfg, it.id, ok(c), 'schedule', day(d), day(d));

    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    await page.click('nav.tabs a:has-text("Week")');
    await page.waitForSelector('section.week-part[data-part="drops"]');
    expect(await page.textContent('.week-when')).toMatch(/^The weekly summary alert goes out every Sunday at 18:00 \(Australia\/Sydney\) when there’s something to say; next \w{3}, \d+ \w{3}, \d+:\d{2} pm\./);
    const row = page.locator('section.week-part[data-part="drops"] li', { hasText: 'Week Demo Headphones' });
    expect(await row.textContent()).toBe('Week Demo Headphones at JB Hi-Fi: $300 $250 (−16.7%) Lowest since tracking began (30 days)');
    await page.screenshot({ path: `${SHOTS}/web-week.png`, fullPage: true });
    await row.locator('a').click();
    await page.waitForSelector(`li.listing.open[data-item="${it.id}"]`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    noErrors(page);
    await ctx.close();
  });
  test('phone: a listing’s sale season, and "Sales coming up" on the week page', async () => {
    // Two past years with a sale starting ten days from today's date. Near an
    // event (mid-December → Boxing Day) the season takes the event's name and dates.
    const DAY = 86_400_000;
    const target = new Date(Date.now() + 10 * DAY);
    const yearsAgo = (n: number, plusDays = 0) => new Date(Date.UTC(target.getUTCFullYear() - n, target.getUTCMonth(), target.getUTCDate(), 1) + plusDays * DAY);
    const it = repo.createItem({ url: 'https://www.jbhifi.com.au/products/season-demo', store: 'JB Hi-Fi', domain: 'jbhifi.com.au', title: 'Season Demo Fridge' }, yearsAgo(3));
    const pts: [Date, number][] = [[yearsAgo(3), 200000], [yearsAgo(2), 160000], [yearsAgo(2, 7), 200000], [yearsAgo(1), 165000], [yearsAgo(1, 7), 200000], [new Date(Date.now() - DAY), 200000]];
    for (const [t, c] of pts) recordCheck(repo, cfg, it.id, ok(c), 'schedule', t, t);

    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    const card = page.locator('li.product', { hasText: 'Season Demo Fridge' });
    await card.locator(`li.listing[data-item="${it.id}"] .listing-row`).click();
    const y1 = target.getUTCFullYear() - 1, y2 = target.getUTCFullYear() - 2;
    expect(await page.textContent('li.listing.open .season')).toMatch(new RegExp(`^Usually cheaper in (early|late) \\w+( \\([^)]+\\))?: dropped then in ${y2} and ${y1}, by about 19%\\. Next: from \\d+ \\w+ \\d{4}( \\(estimated dates\\))?\\.$`));
    await page.click('nav.tabs a:has-text("Week")');
    await page.waitForSelector('section.week-part[data-part="soon"]');
    expect(await page.textContent('section.week-part[data-part="soon"] li')).toMatch(/^Season Demo Fridge at JB Hi-Fi: Usually cheaper in .* · from \w{3}, \d+ \w{3}$/);
    await page.screenshot({ path: `${SHOTS}/web-season.png`, fullPage: true });
    noErrors(page);
    await ctx.close();
  });
});

describe('wrong-product warnings', () => {
  test('desktop: a WH-1000XM5 page in the XM6 product is flagged, left out of Cheapest and Compare, listed on the week page; "It’s the same product" clears it', async () => {
    const add = (store: string, domain: string, slug: string, title: string, gtin: string | null, groupId?: number) =>
      repo.createItem({ url: `https://www.${domain}/p/${slug}`, store, domain, title, gtin, groupId });
    const jb = add('JB Hi-Fi', 'jbhifi.com.au', 'xm6-flag', 'Sony WH-1000XM6 Headphones Black', '4548736162624');
    const ow = add('Officeworks', 'officeworks.com.au', 'xm6-flag', 'Sony WH-1000XM6 Wireless Headphones', '4548736162624', jb.group_id);
    const my = add('Myer', 'myer.com.au', 'xm5-flag', 'WH-1000XM5 Premium Noise Cancelling Wireless Over-Ear Headphones', null, jb.group_id);
    for (const [it, c] of [[jb, 54900], [ow, 52900], [my, 39900]] as const) recordCheck(repo, cfg, it.id, ok(c), 'schedule', new Date(), new Date());

    const ctx = await desktop();
    const page = await open(ctx);
    await signIn(page);
    const card = page.locator(`li.product:has(li.listing[data-item="${my.id}"])`);
    expect(await card.locator('.flag-summary').textContent()).toBe('⚠ 1 store may be a different item');
    expect(await card.locator(`li.listing[data-item="${ow.id}"] .cheapest-badge`).count()).toBe(1); // not the $399 XM5
    const row = card.locator(`li.listing[data-item="${my.id}"]`);
    expect(await row.locator('.flag-badge').textContent()).toBe('Different item?');
    await row.locator('.listing-row').click();
    const flag = page.locator('li.listing.open .idflag');
    expect(await flag.textContent()).toMatch(/^May be a different item: WH-1000XM5 here, WH-1000XM6 on the others\.Not counted for Cheapest/);
    await page.screenshot({ path: `${SHOTS}/web-identity-flag.png`, fullPage: true });

    await page.click('nav.tabs a:has-text("Compare")');
    expect(await page.locator('.compare-row', { hasText: 'Myer' }).count()).toBe(0);
    expect(await page.locator('.compare-row', { hasText: 'JB Hi-Fi, Officeworks' }).first().textContent()).toContain('2 lines · 1 left out (may be a different item)');

    await page.click('nav.tabs a:has-text("Week")');
    await page.waitForSelector('section.week-part[data-part="check"]');
    expect(await page.textContent('section.week-part[data-part="check"] li')).toMatch(/ at Myer: WH-1000XM5 here, WH-1000XM6 on the others$/);
    await page.locator('section.week-part[data-part="check"] li a').click();
    await page.waitForSelector(`li.listing.open[data-item="${my.id}"] .idflag`);
    await page.click('li.listing.open .idflag button:has-text("It’s the same product")');
    await page.waitForSelector(`li.listing.open[data-item="${my.id}"]:not(:has(.idflag))`);
    expect(await card.locator('.flag-summary').count()).toBe(0);
    expect(await card.locator(`li.listing[data-item="${my.id}"] .cheapest-badge`).count()).toBe(1);
    expect(repo.item(my.id)!.identity_ok).toBe('|');
    noErrors(page);
    await ctx.close();
    for (const it of [jb, ow, my]) repo.deleteItem(it.id);
  });
});

describe('Amazon buy box', () => {
  test('phone: "Sold by … · ships from Amazon" and "Only 4 left in stock"; a listing with no featured offer says so', async () => {
    const a = repo.createItem({ url: 'https://www.amazon.com.au/dp/B0793LP27M', store: 'Amazon AU', domain: 'amazon.com.au', title: 'LEGO Kylo Ren’s Shuttle 30380' });
    const b = repo.createItem({ url: 'https://www.amazon.com.au/dp/B0DBM2QF8F', store: 'Amazon AU', domain: 'amazon.com.au', title: 'Google TV Streamer 4K (buy box demo)' });
    recordCheck(repo, cfg, a.id, ok(3494, { seller: 'THIL TRADING AU', shipsFrom: 'Amazon', marketplace: true, availability: 'Only 4 left in stock' }), 'schedule', new Date(), new Date());
    recordCheck(repo, cfg, b.id, ok(15900, { seller: 'Amazon AU', marketplace: false, availability: 'In stock' }), 'schedule', new Date(), new Date());
    recordCheck(repo, cfg, b.id, { status: 'price_not_found', durationMs: 5, result: { ok: false, error: 'price_not_found', extractor: 'amazon-au', store: 'Amazon AU', version: '2', sources: {}, product: { stock: 'out_of_stock', availability: 'No featured offer: see all buying options' } } }, 'schedule', new Date(), new Date());

    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    const rowA = page.locator(`li.listing[data-item="${a.id}"]`);
    expect(await rowA.locator('.badge.in_stock').textContent()).toBe('Only 4 left in stock');
    expect(await rowA.locator('.seller').textContent()).toBe('Sold by THIL TRADING AU · ships from Amazon');
    const rowB = page.locator(`li.listing[data-item="${b.id}"]`);
    expect(await rowB.locator('.badge.out_of_stock').textContent()).toBe('No featured offer');
    expect(await rowB.locator('.seller').textContent()).toBe('No featured offer: only other sellers’ offers (see all buying options)');
    await rowA.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/web-amazon-seller.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    noErrors(page);
    await ctx.close();
    repo.deleteItem(a.id); repo.deleteItem(b.id);
  });
});

describe('I bought this', () => {
  test('phone: mark it bought (current price, today), see the returns window, a drop shows; Week and policies; remove it', async () => {
    const it = repo.createItem({ url: 'https://www.officeworks.com.au/shop/officeworks/p/bought-demo', store: 'Officeworks', domain: 'officeworks.com.au', title: 'Bought Demo Shredder' });
    recordCheck(repo, cfg, it.id, ok(41800), 'schedule', new Date(), new Date());
    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    const row = page.locator(`li.listing[data-item="${it.id}"]`);
    await row.locator('.listing-row').click();
    await page.click('li.listing.open .purchase button:has-text("I bought this")');
    expect(await page.inputValue('li.listing.open .buy-form input[type=number]')).toBe('418');
    await page.click('li.listing.open .buy-form button[type=submit]');
    await page.waitForSelector('li.listing.open .purchase strong');
    expect(await page.textContent('li.listing.open .purchase strong')).toMatch(/^Bought for \$418 on \d+ \w{3}$/);
    expect(await page.textContent('li.listing.open .purchase')).toContain('Officeworks takes change-of-mind returns for 30 days (until');
    expect(await row.locator('.bought').textContent()).toMatch(/^Bought for \$418 on \d+ \w{3} · returns until \d+ \w{3}$/);

    // The price drops: the server alerts (one "down since you bought it") and the listing says so.
    recordCheck(repo, cfg, it.id, ok(37900), 'schedule', new Date(), new Date());
    await page.reload();
    await page.waitForSelector('header.top');
    await page.locator(`li.listing[data-item="${it.id}"] .listing-row`).click();
    expect(await page.textContent('li.listing.open .bought-down')).toBe(' · $39 cheaper now');
    await page.screenshot({ path: `${SHOTS}/web-bought.png`, fullPage: true });

    await page.click('nav.tabs a:has-text("Week")');
    await page.waitForSelector('section.week-part[data-part="bought"]');
    expect(await page.textContent('section.week-part[data-part="bought"] li')).toMatch(/^Bought Demo Shredder at Officeworks: \$379 now, paid \$418 on \d+ \w{3} · returns until \d+ \w{3}$/);

    await page.goto(`${base}/#/price-match`);
    await page.waitForSelector('table.after-table');
    expect(await page.textContent('table.after-table tr[data-store="target.com.au"] td')).toMatch(/^60 days; OnePass members: 365 days/);
    expect(await page.textContent('table.after-table tr[data-store="thegoodguys.com.au"] td:nth-of-type(2)')).toBe('120% of the difference as store credit when the price drops there or at an approved competitor, within 30 days (Gold Service Extras bought in the same transaction)');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: `${SHOTS}/web-after-policies.png`, fullPage: true });

    await page.goto(`${base}/#/`);
    await page.waitForSelector(`li.listing[data-item="${it.id}"]`);
    // The dashboard remembers the open listing: open it only if it isn't.
    if (!(await page.locator(`li.listing.open[data-item="${it.id}"]`).count())) await page.locator(`li.listing[data-item="${it.id}"] .listing-row`).click();
    await page.click('li.listing.open .purchase button:has-text("Remove purchase")');
    await page.waitForSelector('li.listing.open .purchase button:has-text("I bought this")');
    expect(repo.latestPurchase(it.id)).toBeUndefined();
    noErrors(page);
    await ctx.close();
    repo.deleteItem(it.id);
  });

  test('phone: settings: save a location from the footer link, see it again, clear it', async () => {
    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    await page.screenshot({ path: `${SHOTS}/web-header-phone.png` });
    await page.click('header.top a.settings-link');
    await page.waitForSelector('form.location');
    await page.fill('form.location input[name="postcode"]', '2000');
    await page.fill('form.location input[name="suburb"]', 'haymarket');
    await page.click('form.location button:has-text("Save")');
    await page.waitForSelector('.notice.ok');
    expect(await page.textContent('.notice.ok')).toBe('Saved: Haymarket 2000 (NSW).');
    await page.reload();
    await page.waitForSelector('form.location');
    expect(await page.inputValue('form.location input[name="suburb"]')).toBe('Haymarket');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: `${SHOTS}/web-settings.png`, fullPage: true });
    await page.click('form.location button:has-text("Clear")');
    await page.waitForSelector('.notice.ok:has-text("Cleared.")');
    expect(await page.inputValue('form.location input[name="postcode"]')).toBe('');
    noErrors(page);
    await ctx.close();
  });

  test('phone: choose a home store in Settings; the listing shows stock there; None clears it', async () => {
    const it = repo.createItem({ url: 'https://www.rebelsport.com.au/p/demo-ball-1.html', store: 'Rebel', domain: 'rebelsport.com.au', title: 'Demo Ball' });
    recordCheck(repo, cfg, it.id, ok(4999), 'schedule', new Date(), new Date());
    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    await page.click('header.top a.settings-link');
    await page.waitForSelector('.home-stores select[name="rebel"]');
    expect(await page.locator('.home-stores select[name="rebel"] optgroup[label="NSW"] option').count()).toBeGreaterThan(10);
    await page.selectOption('.home-stores select[name="rebel"]', 'P006');
    await page.waitForSelector('.notice.ok:has-text("Rebel: Sydney City")');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: `${SHOTS}/web-home-stores.png`, fullPage: true });
    // A check with that store set reads its stock.
    recordCheck(repo, cfg, it.id, ok(4999, { storeStock: { stock: 'in_stock', note: 'Low stock' } }), 'schedule', new Date(), new Date());
    await page.goto(`${base}/#/`);
    await page.reload();
    await page.waitForSelector(`li.listing[data-item="${it.id}"] .home-store`);
    expect(await page.textContent(`li.listing[data-item="${it.id}"] .home-store`)).toBe('At Sydney City: in stock · Low stock');
    await page.click('header.top a.settings-link');
    await page.waitForSelector('.home-stores select[name="rebel"]');
    await page.selectOption('.home-stores select[name="rebel"]', '');
    await page.waitForSelector('.notice.ok:has-text("Rebel: no home store.")');
    noErrors(page);
    await ctx.close();
    repo.deleteItem(it.id);
  });

  test('phone: delivery on each listing, “with delivery” on the product when it changes the answer, and the delivery table', async () => {
    const a = repo.createItem({ url: 'https://www.myer.com.au/p/demo-kettle', store: 'Myer', domain: 'myer.com.au', title: 'Demo Kettle' });
    const b = repo.createItem({ url: 'https://www.davidjones.com/product/demo-kettle-1', store: 'David Jones', domain: 'davidjones.com', title: 'Demo Kettle', groupId: a.group_id });
    recordCheck(repo, cfg, a.id, ok(9500), 'schedule', new Date(), new Date());
    recordCheck(repo, cfg, b.id, ok(10100), 'schedule', new Date(), new Date());
    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    const card = page.locator(`li.product[data-group="${a.group_id}"]`);
    await card.waitFor();
    expect(await card.locator(`li.listing[data-item="${a.id}"] .delivery`).textContent()).toBe('+$9.95 delivery (free on orders of $99 or more) · free click & collect');
    expect(await card.locator(`li.listing[data-item="${b.id}"] .delivery`).textContent()).toBe('Free delivery (free on orders over $100)');
    expect(await card.locator('.with-delivery').textContent()).toBe('With delivery: $101 at David Jones');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await card.screenshot({ path: `${SHOTS}/web-delivery-card.png` });
    await page.goto(`${base}/#/price-match`);
    await page.waitForSelector('table.delivery-table');
    expect(await page.textContent('table.delivery-table tr[data-store="myer.com.au"] td')).toBe('$9.95; free on orders of $99 or moreFree click & collect');
    expect(await page.textContent('table.delivery-table tr[data-store="costco.com.au"] td')).toMatch(/^Included in the price/);
    noErrors(page);
    await ctx.close();
    repo.deleteItem(a.id); repo.deleteItem(b.id);
  });

  test('phone: tick a member program in Settings; the listing shows your member price and the regular one', async () => {
    const it = repo.createItem({ url: 'https://www.rebelsport.com.au/p/demo-target-set-9.html', store: 'Rebel', domain: 'rebelsport.com.au', title: 'Demo Target Set' });
    recordCheck(repo, cfg, it.id, ok(9999, { memberPriceCents: 7999 }), 'schedule', new Date(), new Date());
    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    const row = page.locator(`li.listing[data-item="${it.id}"]`);
    expect(await row.locator('.price').textContent()).toBe('$99.99');
    expect(await row.locator('.member').count()).toBe(0);
    await page.click('header.top a.settings-link');
    await page.check('.programs input[name="rebel"]');
    await page.waitForSelector('.notice.ok:has-text("Saved: you’re in rebel Active.")');
    await page.screenshot({ path: `${SHOTS}/web-memberships.png`, fullPage: true });
    await page.goto(`${base}/#/`);
    await page.reload();
    await row.waitFor();
    expect(await row.locator('.price').textContent()).toBe('$79.99');
    expect(await row.locator('.member').textContent()).toBe('Member price · $99.99 regular');
    await page.click('header.top a.settings-link');
    await page.uncheck('.programs input[name="rebel"]');
    await page.waitForSelector('.notice.ok:has-text("Saved: not in rebel Active.")');
    noErrors(page);
    await ctx.close();
    repo.deleteItem(it.id);
  });

  test('phone: two bag sizes of one dog food: each listing shows its price per kg, the card the cheapest by the kg', async () => {
    const small = repo.createItem({ url: 'https://www.petbarn.com.au/p/demo-dog-food-3kg/1', store: 'Petbarn', domain: 'petbarn.com.au', title: 'Demo Dog Food 3kg' });
    const big = repo.createItem({ url: 'https://www.petbarn.com.au/p/demo-dog-food-13kg/2', store: 'Petbarn', domain: 'petbarn.com.au', title: 'Demo Dog Food 13kg', groupId: small.group_id });
    recordCheck(repo, cfg, small.id, ok(3549), 'schedule', new Date(), new Date());
    recordCheck(repo, cfg, big.id, ok(11999), 'schedule', new Date(), new Date());
    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    const card = page.locator(`li.product[data-group="${small.group_id}"]`);
    await card.waitFor();
    expect(await card.locator(`li.listing[data-item="${small.id}"] .unit`).textContent()).toBe('3 kg · $11.83/kg');
    expect(await card.locator(`li.listing[data-item="${big.id}"] .unit`).textContent()).toBe('13 kg · $9.23/kg');
    expect(await card.locator('.best-unit').textContent()).toBe('Cheapest per kg: $9.23 at Petbarn (13 kg)');
    await card.screenshot({ path: `${SHOTS}/web-unit-prices.png` });
    noErrors(page);
    await ctx.close();
    repo.deleteItem(small.id); repo.deleteItem(big.id);
  });

  test('phone: sale-week checking in Settings: change the rate, turn it off and on', async () => {
    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    expect(await page.locator('.sale-banner').count()).toBe(0); // SALES=off on this server
    await page.click('header.top a.settings-link');
    await page.waitForSelector('select[name="sale-hours"]');
    expect(await page.locator('select[name="sale-hours"] option').allTextContents()).toEqual(['every hour', 'every 2 hours', 'every 3 hours', 'every 4 hours']);
    await page.selectOption('select[name="sale-hours"]', '3');
    await page.waitForSelector('.notice.ok:has-text("Saved: every 3 hours during sales.")');
    await page.uncheck('input[name="sale-checking"]');
    await page.waitForSelector('.notice.ok:has-text("Saved: sales are checked like any other time (every 6 hours).")');
    await page.screenshot({ path: `${SHOTS}/web-sale-checking.png`, fullPage: true });
    await page.check('input[name="sale-checking"]');
    await page.selectOption('select[name="sale-hours"]', '2');
    await page.waitForSelector('.notice.ok:has-text("Saved: every 2 hours during sales.")');
    noErrors(page);
    await ctx.close();
  });

  test('phone: the Week page lists past sales; a report shows each listing under its verdict', async () => {
    const it = repo.createItem({ url: 'https://www.jbhifi.com.au/products/demo-report-headphones', store: 'JB Hi-Fi', domain: 'jbhifi.com.au', title: 'Report Demo Headphones' });
    const line = (verdict: string, o: object) => ({ itemId: it.id, groupId: it.group_id, name: 'Report Demo Headphones', store: 'JB Hi-Fi', beforeCents: 40000, lowCents: 35000, lowOn: '2026-12-26',
      priorLowCents: 38000, nowCents: 34000, verdict, cheaperNow: true, member: false, stillOnUntil: null, ...o });
    const report = { key: 'boxing-day-2026', id: 'boxing-day', name: 'Boxing Day sales', year: 2026, start: '2026-12-23', end: '2027-01-04', builtAt: '2027-01-05T07:00:00.000Z',
      counts: { new_low: 1, matched_low: 0, dropped: 0, went_up: 0, no_change: 1, added: 0 },
      lines: [line('new_low', {}), line('no_change', { name: 'Report Demo Kettle', store: 'Myer', beforeCents: 20000, lowCents: 20000, lowOn: '2026-12-23', nowCents: 20000, cheaperNow: false, stillOnUntil: '2027-01-10' })] };
    repo.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('sale_report:boxing-day-2026', JSON.stringify(report));
    const ctx = await phone();
    const page = await open(ctx);
    await signIn(page);
    await page.click('nav.tabs a:has-text("Week")');
    const past = page.locator('section.past-sales');
    await past.waitFor();
    expect(await past.locator('li').textContent()).toBe('Boxing Day sales 2026 (23 Dec to 4 Jan): 1 new low · 1 no change');
    await past.locator('a:has-text("Boxing Day sales 2026")').click();
    await page.waitForSelector('section.week-part[data-part="new_low"]');
    expect(await page.textContent('h1')).toBe('Boxing Day sales 2026');
    expect(await page.textContent('section.week-part[data-part="new_low"] li')).toBe('Report Demo Headphones at JB Hi-Fi: $400 $350 on 26 Dec · $340 now Cheaper now');
    expect(await page.textContent('section.week-part[data-part="no_change"] li')).toBe('Report Demo Kettle at Myer: $200 · $200 now · still on until 10 Jan');
    await page.screenshot({ path: `${SHOTS}/web-sale-report.png`, fullPage: true });
    await page.click('section.week-part[data-part="new_low"] li a');
    await page.waitForSelector(`li.listing[data-item="${it.id}"]`);
    noErrors(page);
    await ctx.close();
    repo.db.prepare("DELETE FROM settings WHERE key = 'sale_report:boxing-day-2026'").run();
    repo.deleteItem(it.id);
  });
});
