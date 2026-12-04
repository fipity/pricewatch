// Renders the home-screen icons from web/public/icon.svg with Chromium:
//   ./dev.sh node tools/icons.mjs
// - icon-192.png, icon-512.png: the rounded icon on transparent ("any").
// - icon-maskable-512.png: full-bleed background, the tag inside the
//   central 80 % circle every launcher keeps (Android crops to its shape).
// - apple-touch-icon.png (180): full-bleed, no transparency (iOS rounds it).
// The PNGs are committed; rerun after changing icon.svg.
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const pub = new URL('../web/public/', import.meta.url);
const svg = readFileSync(new URL('icon.svg', pub), 'utf8');
const BLUE = svg.match(/<rect[^>]*fill="(#[0-9a-f]{6})"/i)[1];
// The artwork without its rounded background, for full-bleed versions.
const art = svg.replace(/<rect[^>]*\/>/, '').replace(/<svg[^>]*>|<\/svg>/g, '');

const fullBleed = (scale) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" fill="${BLUE}"/>
  <g transform="translate(64 64) scale(${scale}) translate(-64 -64)">${art}</g></svg>`;

const icons = [
  { file: 'icon-192.png', size: 192, svg },
  { file: 'icon-512.png', size: 512, svg },
  // The tag spans about 72 of 128 units; at 0.8 it sits well inside the 80 % safe circle.
  { file: 'icon-maskable-512.png', size: 512, svg: fullBleed(0.8) },
  { file: 'apple-touch-icon.png', size: 180, svg: fullBleed(0.9) },
];

const browser = await chromium.launch();
for (const i of icons) {
  const page = await browser.newPage({ viewport: { width: i.size, height: i.size } });
  await page.setContent(`<html><body style="margin:0;background:transparent">${i.svg.replace('<svg ', `<svg width="${i.size}" height="${i.size}" `)}</body></html>`);
  writeFileSync(new URL(i.file, pub), await page.screenshot({ omitBackground: true }));
  console.log(`web/public/${i.file} (${i.size}×${i.size})`);
  await page.close();
}
await browser.close();
