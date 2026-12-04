import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, test } from 'vitest';
import { BrowserPool } from '../src/checker/browser.ts';
import { checkUrl, searchUrl } from '../src/checker/check.ts';

// Real Chromium, with every request answered locally: saved fixtures for product
// pages and canned responses for the failure cases. No network.
const fixture = (name: string) => readFileSync(`${import.meta.dirname}/../../shared/test/fixtures/${name}.html`, 'utf8');
const pages: Record<string, { status: number; body: string }> = {
  'https://www.officeworks.com.au/shop/officeworks/p/fellowes-lx820-classic-desktop-stapler-full-strip-white-fel5011401': { status: 200, body: fixture('officeworks-instock') },
  'https://www.amazon.com.au/dp/B0BN28MBJ1': { status: 200, body: fixture('amazon-sale') },
  'https://blocked.example/p/1': { status: 403, body: '<html><head><title>Access Denied</title></head><body>Reference #18.abc</body></html>' },
  'https://challenge.example/p/1': { status: 200, body: '<html><head><title>Just a moment...</title></head><body><div id="challenge-form"></div></body></html>' },
  'https://shop.example/article': { status: 200, body: fixture('generic/not-product') },
  'https://shop.example/no-price': { status: 200, body: fixture('generic/no-price') },
  'https://shop.example/gone': { status: 404, body: '<html><title>Not found</title><h1>Page not found</h1></html>' },
};
// Search pages are answered by prefix (any query): the saved results page.
const searches: Record<string, { status: number; body: string }> = {
  'https://www.officeworks.com.au/shop/officeworks/search?': { status: 200, body: readFileSync(`${import.meta.dirname}/../../shared/test/fixtures/search/officeworks.html`, 'utf8') },
  'https://www.bunnings.com.au/search/': { status: 403, body: '<html><head><title>Access Denied</title></head><body>Reference #18.abc</body></html>' },
};
const UMART_HDD = 'https://www.umart.com.au/product/western-digital-8tb-red-plus-5640rpm-3-5in-nas-hard-drive-wd80efpx-76324';
pages[UMART_HDD] = { status: 200, body: fixture('umart-hdd') };
const pool = new BrowserPool(1000, async (ctx) => {
  await ctx.route('**/*', (r) => {
    const u = r.request().url();
    // An exact model number: Umart's search redirects to the product.
    if (u.startsWith('https://www.umart.com.au/search.php')) return r.fulfill({ status: 302, headers: { location: UMART_HDD } });
    const page = pages[u] ?? Object.entries(searches).find(([p]) => u.startsWith(p))?.[1];
    return page ? r.fulfill({ status: page.status, body: page.body, contentType: 'text/html' }) : r.abort('connectionrefused');
  });
});
const opts = { navTimeoutMs: 10_000, settleMs: 0 };
afterAll(() => pool.close());

describe('checkUrl in Chromium', () => {
  test('reads a product page', async () => {
    const o = await checkUrl(pool, 'https://www.officeworks.com.au/shop/officeworks/p/fellowes-lx820-classic-desktop-stapler-full-strip-white-fel5011401', opts);
    expect(o.status).toBe('ok');
    expect(o.httpStatus).toBe(200);
    expect(o.result?.product).toMatchObject({ priceCents: 2100, stock: 'in_stock', gtin: '043859800070' });
  });
  test('reads Amazon (DOM extractor)', async () => {
    const o = await checkUrl(pool, 'https://www.amazon.com.au/dp/B0BN28MBJ1', opts);
    expect(o.result?.product).toMatchObject({ priceCents: 4900, wasPriceCents: 14900 });
  });
  test('403 Access Denied is "blocked"', async () => {
    expect((await checkUrl(pool, 'https://blocked.example/p/1', opts)).status).toBe('blocked');
  });
  test('a challenge page is "blocked" even with HTTP 200', async () => {
    expect((await checkUrl(pool, 'https://challenge.example/p/1', opts)).status).toBe('blocked');
  });
  test('not a product / no price / 404 / unreachable', async () => {
    expect((await checkUrl(pool, 'https://shop.example/article', opts)).status).toBe('not_product');
    expect((await checkUrl(pool, 'https://shop.example/no-price', opts)).status).toBe('price_not_found');
    expect((await checkUrl(pool, 'https://shop.example/gone', opts))).toMatchObject({ status: 'nav_error', httpStatus: 404 });
    const down = await checkUrl(pool, 'https://unreachable.example/x', opts);
    expect(down.status).toBe('nav_error');
    expect(down.error).toMatch(/ERR_CONNECTION_REFUSED/);
  });
});

describe('searchUrl in Chromium', () => {
  const sopts = { ...opts, scrollPauseMs: 0 };
  test('reads a results page with the shared search reader', async () => {
    const o = await searchUrl(pool, 'https://www.officeworks.com.au/shop/officeworks/search?q=Fellowes%20LX820', sopts);
    expect(o).toMatchObject({ status: 'ok', httpStatus: 200, outcome: { ok: true, store: 'Officeworks', landedOnProduct: false } });
    expect(o.landed).toBeUndefined();
    expect(o.outcome!.results[0]).toMatchObject({ url: 'https://www.officeworks.com.au/shop/officeworks/p/fellowes-lx820-classic-desktop-stapler-full-strip-white-fel5011401', priceCents: 2100 });
  });
  test('a search that opens a product page comes back with the full extraction', async () => {
    const o = await searchUrl(pool, 'https://www.umart.com.au/search.php?cat_id=&keywords=WD80EFPX', sopts);
    expect(o).toMatchObject({ status: 'ok', outcome: { ok: true, landedOnProduct: true } });
    expect(o.outcome!.results).toEqual([expect.objectContaining({ url: UMART_HDD })]);
    expect(o.landed).toMatchObject({ ok: true, store: 'Umart', product: { stock: expect.any(String) } });
    expect(o.landed!.product.priceCents).toBeGreaterThan(0);
  });
  test('blocked and unreachable', async () => {
    expect((await searchUrl(pool, 'https://www.bunnings.com.au/search/products?q=x', sopts)).status).toBe('blocked');
    expect((await searchUrl(pool, 'https://unreachable.example/s?q=x', sopts)).status).toBe('nav_error');
  });
});
