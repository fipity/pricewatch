// Usage: ./dev.sh capture <name> <url> [keep-selector]
// CAPTURE_COOKIES='[{"name":…,"value":…,"url":…}]' sets cookies first (a home store: use
// a Sydney store from a 2000 search, never your own).
// keep-selector (optional): keep only these parts of <body> (plus their ancestors),
// e.g. '#ppd, #productDetails_feature_div' for Amazon, whose pages are huge.
// Saves a rendered product page as shared/test/fixtures/<name>.html, trimmed for a
// public repo: other scripts, styles, tracking attributes, hidden inputs and
// query strings are removed. JSON-LD and the product markup stay.
import { writeFileSync } from 'node:fs';
import { openPage } from './browser.mjs';
import { scrub } from './scrub.mjs';
import { trimPage } from './trim.mjs';

const [name, url, keep] = process.argv.slice(2);
if (!name || !url) { console.error('usage: ./dev.sh capture <name> <url>'); process.exit(2); }
const cookies = process.env.CAPTURE_COOKIES ? JSON.parse(process.env.CAPTURE_COOKIES) : [];
const { browser, page, status } = await openPage(url, { settleMs: 8000, cookies });
const html = await trimPage(page, keep);
const header = `<!-- pricewatch fixture: ${url.split('?')[0]} captured ${new Date().toISOString().slice(0, 10)} (HTTP ${status}), trimmed by tools/capture-fixture.mjs -->\n`;
const out = new URL(`../shared/test/fixtures/${name}.html`, import.meta.url);
writeFileSync(out, header + scrub(html));
console.log(`${name}: HTTP ${status}, ${(html.length / 1024).toFixed(0)} KB → shared/test/fixtures/${name}.html`);
await browser.close();
