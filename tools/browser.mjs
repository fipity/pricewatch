// Shared Playwright setup for the dev tools: a plain, honest browser profile
// (real Chrome UA, en-AU, Sydney time, normal viewport). No stealth tricks.
import { chromium } from 'playwright';

export const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';

/** cookies: Playwright cookie objects ({ name, value, url }), e.g. a chosen home store. */
export async function openPage(url, { settleMs = 6000, blockAssets = true, scroll = false, cookies = [] } = {}) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    locale: 'en-AU', timezoneId: 'Australia/Sydney', viewport: { width: 1366, height: 768 }, userAgent: USER_AGENT,
  });
  if (blockAssets) await ctx.route('**/*', (r) => (['image', 'font', 'media'].includes(r.request().resourceType()) ? r.abort() : r.continue()));
  if (cookies.length) await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(settleMs);
  if (scroll) await scrollThrough(page);
  return { browser, page, status: response?.status() };
}

/** Scroll down the page in steps (and back), so lazily drawn cards and prices render. */
export async function scrollThrough(page, steps = 8) {
  for (let i = 1; i <= steps; i++) {
    await page.evaluate((f) => window.scrollTo(0, document.body.scrollHeight * f), i / steps);
    await page.waitForTimeout(400);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(500);
}
