// Usage: ./dev.sh node tools/scrub-fixtures.mjs [file...]
// Applies tools/scrub.mjs to fixtures in place (all of shared/test/fixtures by default).
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { scrub } from './scrub.mjs';

const dir = new URL('../shared/test/fixtures/', import.meta.url).pathname;
const files = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync(dir).filter((f) => f.endsWith('.html')).map((f) => dir + f);
for (const f of files) {
  const before = readFileSync(f, 'utf8');
  const after = scrub(before);
  if (after !== before) { writeFileSync(f, after); console.log('scrubbed', f.replace(dir, '')); }
}
