// Usage: ./dev.sh search <store-id> "<query>" [--save <fixture-name>]
// Opens the store's search page for the query in Chromium (scrolling so lazy
// cards render), runs the shared search reader from dist/extractor.js and
// prints the results. --save also writes a trimmed, scrubbed fixture to
// shared/test/fixtures/search/<name>.html (only the result cards are kept).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { extractors } from '../shared/src/registry.ts';
import { openPage } from './browser.mjs';
import { scrub } from './scrub.mjs';
import { trimPage } from './trim.mjs';

const args = process.argv.slice(2);
const saveAt = args.indexOf('--save');
const save = saveAt >= 0 ? args.splice(saveAt, 2)[1] : null;
const [id, query] = args;
const ex = extractors.find((e) => e.id === id);
if (!ex || !query) {
  console.error(`usage: ./dev.sh search <store-id> "<query>" [--save <name>]\nsearchable: ${extractors.filter((e) => e.search).map((e) => e.id).join(', ')}`);
  process.exit(2);
}
if (!ex.search) { console.error(`${ex.store} has no search reader (see its extractor for why).`); process.exit(1); }

// Where the cards are, for trimming fixtures (stores whose cards are found by code name a container).
const KEEP = { goodguys: '[data-cnstrc-search]' };
const bundle = readFileSync(new URL('../shared/dist/extractor.js', import.meta.url), 'utf8');
const { browser, page, status } = await openPage(ex.search.url(query), { settleMs: 7000, scroll: true });
const result = await page.evaluate(`${bundle}\n;Pricewatch.search(document, location.href)`);
console.log(`${ex.store}: HTTP ${status} ${page.url()}`);
console.log(`ok=${result.ok}${result.error ? ` (${result.error})` : ''}${result.landedOnProduct ? ' (search opened the product page)' : ''}, ${result.results.length} results`);
for (const r of result.results) console.log(`  ${r.priceCents != null ? ('$' + (r.priceCents / 100).toFixed(2)).padStart(10) : '         -'}  ${r.title.slice(0, 70)}${r.mpn ? `  [${r.mpn}]` : ''}\n              ${r.url}`);

if (save) {
  const html = await trimPage(page, result.landedOnProduct ? undefined : (KEEP[id] ?? ex.search.cardSelector));
  const dir = new URL('../shared/test/fixtures/search/', import.meta.url);
  mkdirSync(dir, { recursive: true });
  const header = `<!-- pricewatch fixture: ${page.url()} captured ${new Date().toISOString().slice(0, 10)} (HTTP ${status}), search "${query}", trimmed by tools/search-store.mjs -->\n`;
  writeFileSync(new URL(`${save}.html`, dir), header + scrub(html));
  console.log(`saved shared/test/fixtures/search/${save}.html`);
}
await browser.close();
