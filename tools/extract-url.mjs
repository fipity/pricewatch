// Usage: ./dev.sh extract <url>
// Loads a live page in Chromium, injects shared/dist/extractor.js and prints the result.
import { readFileSync } from 'node:fs';
import { openPage } from './browser.mjs';

const url = process.argv[2];
if (!url) { console.error('usage: ./dev.sh extract <url>'); process.exit(2); }
const bundle = readFileSync(new URL('../shared/dist/extractor.js', import.meta.url), 'utf8');
const { browser, page, status } = await openPage(url);
const result = await page.evaluate(`${bundle}\n;Pricewatch.extract(document, location.href)`);
console.log(JSON.stringify({ httpStatus: status, ...result }, null, 2));
await browser.close();
