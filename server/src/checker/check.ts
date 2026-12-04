import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { ExtractResult, SearchOutcome } from '@pricewatch/shared';
import type { Page } from 'playwright';
import type { BrowserPool } from './browser.ts';
import type { CheckOutcome, SearchCheck } from './types.ts';

const require = createRequire(import.meta.url);
/** The same extractor bundle the extension injects (shared/dist/extractor.js). */
export const EXTRACTOR_JS = readFileSync(require.resolve('@pricewatch/shared/extractor.js'), 'utf8');

const BLOCK_TITLE = /access denied|attention required|just a moment|are you a robot|captcha|forbidden|pardon our interruption|request blocked|bot detection/i;

async function runExtractor(page: Page): Promise<ExtractResult> {
  // page.evaluate isn't subject to the page's Content-Security-Policy, unlike a <script> tag.
  return page.evaluate(`${EXTRACTOR_JS}\n;Pricewatch.extract(document, location.href)`) as Promise<ExtractResult>;
}

async function looksBlocked(page: Page, httpStatus?: number): Promise<boolean> {
  if (httpStatus && [401, 403, 429, 503].includes(httpStatus)) return true;
  const title = await page.title().catch(() => '');
  if (BLOCK_TITLE.test(title)) return true;
  return page.evaluate(() => !!document.querySelector('#challenge-form, #cf-challenge-running, iframe[src*="captcha"], [class*="captcha" i]')).catch(() => false);
}

export interface CheckOptions { navTimeoutMs: number; settleMs?: number }

/** Load a product page in Chromium and read it with the shared extractor. */
export async function checkUrl(pool: BrowserPool, url: string, opts: CheckOptions): Promise<CheckOutcome> {
  const started = Date.now();
  const done = (o: Omit<CheckOutcome, 'durationMs'>): CheckOutcome => ({ ...o, durationMs: Date.now() - started });
  try {
    return await pool.withContext(async (ctx) => {
      const page = await ctx.newPage();
      let httpStatus: number | undefined;
      try {
        const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: opts.navTimeoutMs });
        httpStatus = res?.status();
      } catch (e) {
        const msg = (e as Error).message.split('\n')[0]!;
        return done({ status: /timeout/i.test(msg) ? 'timeout' : 'nav_error', error: msg });
      }
      // Let client-side rendering finish; many shops fetch prices after load.
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
      await page.waitForTimeout(opts.settleMs ?? 1500);
      let result = await runExtractor(page);
      if (!result.ok) {
        await page.waitForTimeout(5000); // one more chance for late-rendered prices
        result = await runExtractor(page);
      }
      if (result.ok) return done({ status: 'ok', httpStatus, result });
      if (await looksBlocked(page, httpStatus)) return done({ status: 'blocked', httpStatus, result, error: `blocked (HTTP ${httpStatus ?? '?'}: ${await page.title().catch(() => '')})` });
      if (httpStatus && httpStatus >= 400) return done({ status: 'nav_error', httpStatus, result, error: `HTTP ${httpStatus}` });
      return done({ status: result.error ?? 'price_not_found', httpStatus, result });
    });
  } catch (e) {
    return done({ status: 'nav_error', error: (e as Error).message.split('\n')[0] });
  }
}

async function runSearch(page: Page): Promise<SearchOutcome> {
  return page.evaluate(`${EXTRACTOR_JS}\n;Pricewatch.search(document, location.href)`) as Promise<SearchOutcome>;
}

/** Scroll down in steps (and back) so lazily drawn result cards and prices render. */
async function scrollThrough(page: Page, steps = 8, pauseMs = 400) {
  for (let i = 1; i <= steps; i++) {
    await page.evaluate((f) => window.scrollTo(0, document.body.scrollHeight * f), i / steps).catch(() => {});
    await page.waitForTimeout(pauseMs);
  }
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
}

/**
 * Load a store's search page and read its results with the shared search reader,
 * the way tools/search-store.mjs was checked against each store: let it settle,
 * scroll through so lazy cards render, read; one more try a little later if
 * nothing showed. A search that opens a product page is extracted in full.
 */
export async function searchUrl(pool: BrowserPool, url: string, opts: CheckOptions & { scrollPauseMs?: number }): Promise<SearchCheck> {
  const started = Date.now();
  const done = (o: Omit<SearchCheck, 'durationMs'>): SearchCheck => ({ ...o, durationMs: Date.now() - started });
  try {
    return await pool.withContext(async (ctx) => {
      const page = await ctx.newPage();
      let httpStatus: number | undefined;
      try {
        const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: opts.navTimeoutMs });
        httpStatus = res?.status();
      } catch (e) {
        const msg = (e as Error).message.split('\n')[0]!;
        return done({ status: /timeout/i.test(msg) ? 'timeout' : 'nav_error', error: msg });
      }
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
      await page.waitForTimeout(opts.settleMs ?? 3000);
      await scrollThrough(page, 8, opts.scrollPauseMs ?? 400);
      let outcome = await runSearch(page);
      if (!outcome.ok && outcome.error === 'no_results') {
        await page.waitForTimeout(opts.settleMs === 0 ? 0 : 4000);
        outcome = await runSearch(page);
      }
      if (!outcome.ok && await looksBlocked(page, httpStatus)) return done({ status: 'blocked', httpStatus, outcome, error: `blocked (HTTP ${httpStatus ?? '?'}: ${await page.title().catch(() => '')})` });
      if (!outcome.ok && httpStatus && httpStatus >= 400) return done({ status: 'nav_error', httpStatus, outcome, error: `HTTP ${httpStatus}` });
      const landed = outcome.landedOnProduct ? await runExtractor(page) : undefined;
      return done({ status: 'ok', httpStatus, outcome, landed });
    });
  } catch (e) {
    return done({ status: 'nav_error', error: (e as Error).message.split('\n')[0] });
  }
}
