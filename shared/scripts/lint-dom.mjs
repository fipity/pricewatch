// Extractors run in real browsers and in happy-dom (tests). Layout-dependent APIs
// give different answers in the two, so tests could pass while live pages fail.
// This check bans them from shared/src.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const BANNED = /\b(innerText|outerText|getComputedStyle|offsetParent|offsetWidth|offsetHeight|getBoundingClientRect|getClientRects|checkVisibility)\b/;
const root = new URL('../src', import.meta.url).pathname;
const files = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : [join(d, f)]));
let bad = 0;
for (const file of files(root).filter((f) => f.endsWith('.ts'))) {
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (BANNED.test(line) && !line.trim().startsWith('*') && !line.trim().startsWith('//')) {
      console.error(`${file.replace(root, 'src')}:${i + 1}: layout-dependent DOM API (use textContent/getAttribute): ${line.trim()}`);
      bad++;
    }
  });
}
if (bad) process.exit(1);
console.log('lint-dom: ok');
