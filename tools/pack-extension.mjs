// Packs a built extension (extension/dist) for the laptop updater:
//   node tools/pack-extension.mjs extension/dist extension/pack
// Writes <out>/pricewatch-extension.tar.gz, <out>/build.json (the dist's
// build.json plus sha256 and size of the tarball) and copies the updater
// scripts. The server serves <out> at /extension/.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const [dist = 'extension/dist', out = 'extension/pack'] = process.argv.slice(2);
const build = JSON.parse(readFileSync(resolve(dist, 'build.json'), 'utf8'));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const tgz = resolve(out, 'pricewatch-extension.tar.gz');
execFileSync('tar', ['-czf', tgz, '-C', dist, '.']);
const sha256 = createHash('sha256').update(readFileSync(tgz)).digest('hex');
writeFileSync(resolve(out, 'build.json'), JSON.stringify({ ...build, sha256, size: statSync(tgz).size }, null, 2) + '\n');
for (const f of ['install.sh', 'pricewatch-extension-update']) copyFileSync(new URL(`../extension/updater/${f}`, import.meta.url), resolve(out, f));
console.log(`packed ${build.version} (${build.build}) → ${out}`);
