import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { extractFixture, loadFixture } from './helpers.ts';
import { search } from '../src/index.ts';

// Runs the built dist/extractor.js (the exact file the extension and server inject)
// in real Chromium against every fixture, and checks it agrees with the happy-dom
// result. Catches code that behaves differently in a real DOM.
const dir = `${import.meta.dirname}/fixtures`;
const fixtures = [
  ...readdirSync(dir).filter((f) => f.endsWith('.html')),
  ...readdirSync(`${dir}/generic`).filter((f) => f.endsWith('.html')).map((f) => `generic/${f}`),
].map((f) => f.replace(/\.html$/, ''));
const searchFixtures = readdirSync(`${dir}/search`).filter((f) => f.endsWith('.html')).map((f) => `search/${f.replace(/\.html$/, '')}`);
const bundle = readFileSync(`${import.meta.dirname}/../dist/extractor.js`, 'utf8');

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser?.close(); });

describe('dist/extractor.js in Chromium matches happy-dom', () => {
  test.each(fixtures)('%s', async (name) => {
    const html = readFileSync(`${dir}/${name}.html`, 'utf8');
    const url = html.match(/pricewatch fixture: (\S+)/)![1]!;
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    await ctx.route('**/*', (r) => (r.request().url() === url ? r.fulfill({ body: html, contentType: 'text/html' }) : r.abort()));
    const page = await ctx.newPage();
    await page.goto(url);
    // Injected the way the server does it: page.evaluate isn't subject to the page's CSP.
    const live = await page.evaluate(`${bundle}\n;Pricewatch.extract(document, location.href)`);
    await ctx.close();
    expect(live).toEqual(JSON.parse(JSON.stringify(extractFixture(name))));
  });
});

describe('search() in dist/extractor.js in Chromium matches happy-dom', () => {
  test.each([...searchFixtures, 'scorptec-sale-oos', 'ple-chair'])('%s', async (name) => {
    const html = readFileSync(`${dir}/${name}.html`, 'utf8');
    const url = html.match(/pricewatch fixture: (\S+)/)![1]!;
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    await ctx.route('**/*', (r) => (r.request().url() === url ? r.fulfill({ body: html, contentType: 'text/html' }) : r.abort()));
    const page = await ctx.newPage();
    await page.goto(url);
    const live = await page.evaluate(`${bundle}\n;Pricewatch.search(document, location.href)`);
    await ctx.close();
    const { doc } = loadFixture(name);
    expect(live).toEqual(JSON.parse(JSON.stringify(search(doc, url))));
  });
});
