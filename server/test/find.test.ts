import { describe, expect, test } from 'vitest';
import { extractors } from '@pricewatch/shared';
import {
  cleanTitle, defaultStores, estimateSeconds, expectedLoads, timingOf, foundText, isVariant, judge, profileOf, queriesFor, sameBrand, scoreCandidate, sections, SECTIONS, searchableById, toOpen, type Profile,
} from '../src/find.ts';
import type { GroupRow, ItemRow } from '../src/repo.ts';

const group = (over: Partial<GroupRow> = {}): GroupRow => ({ id: 1, name: 'Fellowes LX820 Classic Desktop Stapler', gtin: null, mpn: null, created_at: '', auto_find: 1, ...over });
const item = (over: Partial<ItemRow> = {}): ItemRow => ({
  id: 1, group_id: 1, url: 'https://www.jbhifi.com.au/products/x', store: 'JB Hi-Fi', domain: 'jbhifi.com.au', title: 'Fellowes LX820 Classic Desktop Stapler',
  image_url: null, currency: 'AUD', gtin: null, mpn: null, sku: null, brand: 'Fellowes', alert_any_drop: 1, drop_threshold_pct: null, alert_back_in_stock: 1,
  target_price_cents: null, target_alerted: 0, price_cents: 2100, was_price_cents: null, stock: 'in_stock', last_status: 'ok', last_error: null, browse_only: 0, last_seen_at: null, marketplace: null, identity_ok: null, seller: null, ships_from: null, availability: null, title_edited: 0, store_stock: null, public_price_cents: null, member_price_cents: null, member_applied: 0,
  last_checked_at: null, last_ok_at: null, baseline_at: null, alert_ref_cents: null, next_check_at: '', retry_attempt: 0, fail_streak: 0,
  broken_alerted: 0, paused: 0, created_at: '', ...over,
});
const profile = (g: Partial<GroupRow> = {}, ...items: Partial<ItemRow>[]): Profile => profileOf(group(g), (items.length ? items : [{}]).map((i, n) => item({ id: n + 1, ...i })));

describe('stores', () => {
  test('every searchable store is in exactly one section; Mwave (not searchable) in none', () => {
    const listed = sections().flatMap((s) => s.stores);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.sort()).toEqual(extractors.filter((e) => e.search).map((e) => e.id).sort());
    expect(listed).not.toContain('mwave');
    expect(sections().map((s) => s.id)).toEqual(['tech', 'home', 'outdoor', 'cameras', 'health', 'pets', 'auto', 'tools', 'craft', 'furniture', 'general']);
  });
  test('default: everything except stores unticked last time and stores the product is already at', () => {
    const d = defaultStores(new Set(['jbhifi']), new Set(['bcf', 'rebel']));
    expect(d).not.toContain('jbhifi');
    expect(d).not.toContain('bcf');
    expect(d).toContain('officeworks');
    const optIn = SECTIONS.filter((s) => s.optIn).flatMap((s) => s.stores).length;
    expect(d).toHaveLength(extractors.filter((e) => e.search).length - 3 - optIn);
  });
  test('opt-in sections (pets, health…) are ticked only for a product already listed in one of their stores', () => {
    expect(defaultStores(new Set(), new Set())).not.toContain('petbarn');
    expect(defaultStores(new Set(), new Set())).toContain('amazon-au');
    const d = defaultStores(new Set(['priceline']), new Set());
    expect(d).toContain('chemistwarehouse');
    expect(d).not.toContain('priceline');
    expect(d).not.toContain('petbarn');
    expect(SECTIONS.find((s) => s.id === 'general')?.optIn).toBeFalsy();
    // A drill at Bunnings ticks Tools; oil at Supercheap ticks Auto parts.
    expect(defaultStores(new Set(['bunnings']), new Set())).toContain('sydneytools');
    expect(defaultStores(new Set(['supercheap']), new Set())).toEqual(expect.arrayContaining(['repco', 'autobarn']));
    expect(defaultStores(new Set(['bunnings']), new Set())).not.toContain('repco');
  });
});

describe('queries', () => {
  test('clean titles: no bracketed colour, marketing tail, quotes as inches, brand first, 7 words max', () => {
    expect(cleanTitle('Apple iPhone 17 Pro Max 256GB (Deep Blue)', 'APPLE')).toBe('Apple iPhone 17 Pro Max 256GB');
    expect(cleanTitle('Samsung ViewFinity S7 S70H 27" 4K UHD IPS Monitor')).toBe('Samsung ViewFinity S7 S70H 27in 4K UHD');
    expect(cleanTitle('Cast Iron Grill Press Weight - with Wooden Handle - Cast Iron Bacon Press', 'DFWEIHUI')).toBe('Dfweihui Cast Iron Grill Press Weight');
    expect(cleanTitle('Google TV Streamer 4K - Porcelain', 'GOOGLE')).toBe('Google TV Streamer 4K');
    expect(cleanTitle('Ryobi 18V ONE+ Drill Driver Kit, Black and Green', 'RYOBI ONE+')).toBe('Ryobi 18V ONE+ Drill Driver Kit');
    expect(cleanTitle('LG 65" C5 OLED TV', 'LG')).toBe('LG 65in C5 OLED TV');
  });
  test('model number first, barcode only where the store search takes one, then the name', () => {
    const p = profile({ mpn: 'LS27H700EAEXXY', gtin: '8806099171797', name: 'Samsung ViewFinity S7 S70H 27" 4K Monitor' }, { brand: 'Samsung' });
    expect(queriesFor(p, searchableById('umart')!)).toEqual([
      { kind: 'mpn', q: 'LS27H700EAEXXY' }, { kind: 'gtin', q: '8806099171797' }, { kind: 'title', q: 'Samsung ViewFinity S7 S70H 27in 4K Monitor' },
    ]);
    expect(queriesFor(p, searchableById('scorptec')!).map((q) => q.kind)).toEqual(['mpn', 'title']);
    // No model number: barcode (JB takes one), then name. Nothing usable: just the name.
    expect(queriesFor(profile({}, { gtin: '043859800070' }), searchableById('jbhifi')!).map((q) => q.kind)).toEqual(['gtin', 'title']);
    expect(queriesFor(profile({}, { mpn: '123' }), searchableById('jbhifi')!).map((q) => q.kind)).toEqual(['title']);
  });
  test('only stores checked live accept barcodes', () => {
    expect(extractors.filter((e) => e.search?.gtin).map((e) => e.id).sort()).toEqual(['jbhifi', 'kathmandu', 'officeworks', 'petbarn', 'spotlight', 'teds', 'umart']);
  });
});

describe('scoring', () => {
  const p = profile({ gtin: '043859800070', mpn: 'FEL5011401' });
  test('barcode, model number (field or in the title, either way), then name similarity', () => {
    expect(scoreCandidate(p, { title: 'Stapler', gtin: '0043859800070' })).toMatchObject({ score: 1, reason: 'gtin' });
    expect(scoreCandidate(p, { title: 'Stapler', mpn: 'fel-5011401' })).toMatchObject({ score: 0.95, reason: 'mpn' });
    expect(scoreCandidate(p, { title: 'Fellowes Stapler (FEL5011401)' })).toMatchObject({ reason: 'mpn' });
    const q = profile({ name: 'Samsung ViewFinity S70H LS27H700EAEXXY' }, { title: 'Samsung ViewFinity S70H LS27H700EAEXXY' });
    expect(scoreCandidate(q, { title: 'Monitor', mpn: 'LS27H700EAEXXY' })).toMatchObject({ reason: 'mpn' });
    expect(scoreCandidate(p, { title: 'Fellowes LX820 Classic Desktop Stapler Full Strip White' }).score).toBeGreaterThan(0.7);
    expect(scoreCandidate(p, { title: 'Fellowes LX840 EasyPress Stapler Half Strip White' }).score).toBeLessThan(0.45);
  });
  test('brands: equal first word, ours inside their title, unknown is fine', () => {
    const r = profile({ name: 'Ryobi 18V Drill Driver Kit' }, { brand: 'RYOBI ONE+', title: 'Ryobi 18V Drill Driver Kit' });
    expect(sameBrand(r, { title: 'x', brand: 'Ryobi' })).toBe(true);
    expect(sameBrand(r, { title: 'Ryobi drill' })).toBe(true);
    expect(sameBrand(r, { title: 'Ozito 18V drill', brand: 'Ozito' })).toBe(false);
    expect(sameBrand(profile({}, { brand: null }), { title: 'anything', brand: 'Ozito' })).toBe(true);
  });
  test('variants: other size, capacity or colour', () => {
    expect(isVariant('Apple iPhone 17 Pro Max 256GB Deep Blue', 'Apple iPhone 17 Pro Max 512GB Deep Blue')).toBe(true);
    expect(isVariant('Apple iPhone 17 Pro Max 256GB Deep Blue', 'Apple iPhone 17 Pro Max 256GB Cosmic Orange')).toBe(true);
    expect(isVariant('LG 65" C5 OLED', 'LG 55in C5 OLED')).toBe(true);
    expect(isVariant('Apple iPhone 17 Pro Max 256GB Deep Blue', 'iPhone 17 Pro Max 256GB')).toBe(false);
  });
});

describe('judging a listing', () => {
  const p = profile({ name: 'Apple iPhone 17 Pro Max 256GB (Deep Blue)', gtin: '195950639278' }, { title: 'Apple iPhone 17 Pro Max 256GB (Deep Blue)', brand: 'APPLE', price_cents: 199900 });
  test('same barcode is strong, even with a different-looking name', () => {
    expect(judge(p, { title: 'iPhone 17 Pro Max 256GB Deep Blue', gtin: '195950639278', priceCents: 219700 }, true)).toEqual({ match: 'strong', reason: 'gtin', score: 1, flags: [] });
  });
  test('similar name and brand is possible; other brand or other barcode is out', () => {
    expect(judge(p, { title: 'Apple iPhone 17 Pro Max 256GB - Deep Blue', priceCents: 199900 }, true)).toMatchObject({ match: 'possible', reason: 'title', flags: [] });
    expect(judge(p, { title: 'Apple iPhone 17 Pro Max 256GB Deep Blue', brand: 'Generic', priceCents: 199900 }, true)).toBeNull();
    expect(judge(p, { title: 'Apple iPhone 17 Pro Max 256GB Deep Blue', gtin: '195950639285', priceCents: 199900 }, true)).toBeNull();
    expect(judge(p, { title: 'Samsung Galaxy S26 Ultra', priceCents: 199900 }, true)).toBeNull();
  });
  test('flags: far-off price (accessory or bundle), variant, unconfirmed', () => {
    expect(judge(p, { title: 'Apple iPhone 17 Pro Max 256GB Deep Blue Case', priceCents: 4900 }, true)?.flags).toEqual(['price_far']);
    expect(judge(p, { title: 'Apple iPhone 17 Pro Max 512GB Deep Blue', priceCents: 239900 }, true)?.flags).toEqual(['variant']);
    expect(judge(p, { title: 'Apple iPhone 17 Pro Max 256GB Deep Blue', priceCents: 199900 }, false)?.flags).toEqual(['unconfirmed']);
    // Seen live at PLE: an ex-demo unit of the same monitor.
    expect(judge(p, { title: 'EX-DEMO Apple iPhone 17 Pro Max 256GB Deep Blue', priceCents: 169900 }, true)?.flags).toEqual(['not_new']);
    expect(judge(p, { title: 'Apple iPhone 17 Pro Max 256GB Deep Blue (Renewed)', priceCents: 169900 }, true)?.flags).toEqual(['not_new']);
    expect(judge(p, { title: 'Apple iPhone 17 Pro Max 256GB Deep Blue - Used Like New', priceCents: 169900 }, true)?.flags).toEqual(['not_new']);
    expect(judge(profile({}, { price_cents: null }), { title: 'Fellowes LX820 Classic Desktop Stapler', priceCents: 1 }, true)?.flags).toEqual([]);
  });
  test('only good-enough results are opened, best first', () => {
    const picks = toOpen(p, [
      { url: 'a', title: 'Apple iPhone 17 Pro Max Clear Case with MagSafe' },
      { url: 'b', title: 'Apple iPhone 17 Pro Max 256GB Deep Blue' },
      { url: 'c', title: 'Apple iPhone 17 Pro Max 512GB Deep Blue' },
      { url: 'd', title: 'Some Other Phone' },
    ], 2);
    expect(picks.map((r) => r.url)).toEqual(['b', 'c']);
  });
});

test('the "finished" alert text', () => {
  expect(foundText('Google TV Streamer 4K', [
    { store: 'Officeworks', priceCents: 14900, match: 'strong', flags: [], tracked: false },
    { store: 'The Good Guys', priceCents: 15900, match: 'possible', flags: [], tracked: false },
    { store: 'The Good Guys', priceCents: 9900, match: 'possible', flags: ['not_new'], tracked: false },
    { store: 'Amazon AU', priceCents: null, match: 'possible', flags: [], tracked: false },
    { store: 'JB Hi-Fi', priceCents: 10000, match: 'strong', flags: [], tracked: true },
  ], 6, ['Bunnings'])).toEqual({
    title: 'Found: Google TV Streamer 4K',
    message: 'At 3 other stores, cheapest $149 at Officeworks\n1 with the same barcode or model number\nTick the ones to track.\nCouldn\'t search: Bunnings',
  });
  // Only name matches: the cheapest clean one (not the ex-demo).
  expect(foundText('Thing', [
    { store: 'PLE', priceCents: 22898, match: 'possible', flags: ['not_new'], tracked: false },
    { store: 'Umart', priceCents: 34900, match: 'possible', flags: [], tracked: false },
  ], 2, []).message).toMatch(/^At 2 other stores, cheapest \$349 at Umart/);
  expect(foundText('Thing', [], 1, [])).toEqual({ title: 'Not found elsewhere: Thing', message: 'Searched 1 store: no matching listings.' });
});

describe('time estimate', () => {
  const t = timingOf({ DOMAIN_GAP_SECONDS: 60, CHECK_CONCURRENCY: 1 });
  test('the longer of: every load in a row, or the busiest store with its gaps', () => {
    expect(t).toEqual({ loadSeconds: 20, gapSeconds: 75, concurrency: 1 });
    expect(estimateSeconds([], t)).toBe(0);
    expect(estimateSeconds([0, 0], t)).toBe(0);
    expect(estimateSeconds([1], t)).toBe(20);
    expect(estimateSeconds([4], t)).toBe(4 * 20 + 3 * 75); // one store: its gaps dominate
    expect(estimateSeconds(Array(16).fill(4), t)).toBe(16 * 4 * 20); // many stores: loads in a row dominate
    expect(estimateSeconds([4, 4], { ...t, concurrency: 2 })).toBe(4 * 20 + 3 * 75);
  });
  test('the live run of 2026-12-04 (5 stores, 9.5 minutes) comes out in the right range', () => {
    // Scorptec and PLE had 2 queries (model number, name); Umart, JB and Officeworks 3 (+ barcode).
    const s = estimateSeconds([2, 3, 2, 3, 3].map(expectedLoads), t);
    expect(s / 60).toBeGreaterThan(6);
    expect(s / 60).toBeLessThan(12);
  });
});
