import { describe, expect, test } from 'vitest';
import { conflictParts, identitySig, productConflicts, unflagged, wouldConflict } from '../src/identity.ts';
import { profileOf } from '../src/find.ts';
import type { ItemRow } from '../src/repo.ts';

let id = 0;
const row = (store: string, title: string, gtin: string | null = null, mpn: string | null = null, over: Partial<ItemRow> = {}): ItemRow => ({
  id: ++id, group_id: 1, url: `https://example.com/${id}`, store, domain: 'example.com', title, image_url: null, currency: 'AUD', gtin, mpn, sku: null, brand: 'Sony',
  alert_any_drop: 1, drop_threshold_pct: null, alert_back_in_stock: 1, target_price_cents: null, target_alerted: 0, price_cents: 50000, was_price_cents: null,
  stock: 'in_stock', last_status: 'ok', last_error: null, browse_only: 0, last_seen_at: null, marketplace: null, identity_ok: null, seller: null, ships_from: null, availability: null,
  paused: 0, next_check_at: '', last_checked_at: null, last_ok_at: null, retry_attempt: 0, fail_streak: 0, broken_alerted: 0, created_at: '',
  ...over,
} as ItemRow);

/** The live Sony WH-1000XM6 product of 2026-12-06: two Myer WH-1000XM5 pages filed in it. */
const xm6 = () => [
  row('JB Hi-Fi', 'Sony WH-1000XM6 Premium Noise Cancelling Over-Ear Headphones (Black)', '4548736162624'),
  row('Officeworks', 'Sony WH-1000XM6 Wireless Noise Cancelling Headphones Black', '4548736162624', 'WH1000XM6B'),
  row('The Good Guys', 'Sony WH-1000XM6 Premium Noise Cancelling Headphones - Black', '4548736162624'),
  row('Amazon AU', 'Sony WH1000XM6 Noise Cancelling Wireless Over-Ear Headphones Blue', null, 'WH1000XM6'),
  row('Myer', 'WH-1000XM5 Premium Noise Cancelling Wireless Over-Ear Headphones in Black'),
  row('Myer', 'WH-1000XM5 Premium Noise Cancelling Wireless Over-Ear Headphones'),
  row('Amazon AU', 'Sony WH-1000XM6 Wireless Noise Cancelling Headphones, Hi-Res Audio - Black', null, 'Sony WH-1000XM6'),
  row('Bunnings', 'Sony WH-1000XM6 Premium Noise Cancelling Wireless Over-Ear Headphones - Sandstone'),
];

describe('wrong-product warnings', () => {
  test('the live XM6 product: both Myer XM5 pages flagged, nothing else', () => {
    const items = xm6();
    const f = productConflicts(items);
    expect([...f.keys()]).toEqual([items[4]!.id, items[5]!.id]);
    expect(f.get(items[4]!.id)!.reason).toBe('WH-1000XM5 here, WH-1000XM6 on the others');
    expect(f.get(items[4]!.id)!.with).toHaveLength(6);
  });

  test('the live Google TV Streamer: maker model vs part number is not a warning', () => {
    const items = [
      row('JB Hi-Fi', 'Google TV Streamer 4K (Hazel)', '810037291247'),
      row('Amazon AU', 'Google TV Streamer (4K) - Hazel', null, 'GRS6B'),
      row('Officeworks', 'Google TV Streamer 4K Hazel', '810037291247', 'GA05662-AU'),
    ];
    expect(productConflicts(items).size).toBe(0);
  });

  test('two listings that only disagree with each other: both flagged, by barcode', () => {
    const [a, b] = [row('JB Hi-Fi', 'Thing', '9300000000011'), row('Myer', 'Thing', '9300000000028')];
    const f = productConflicts([a!, b!]);
    expect(f.get(a!.id)!.reason).toBe('barcode 9300000000011 here, barcode 9300000000028 on Myer');
    expect(f.get(b!.id)!.reason).toBe('barcode 9300000000028 here, barcode 9300000000011 on JB Hi-Fi');
  });

  test('"It’s the same product" clears it, until the barcode or model number changes', () => {
    const items = xm6();
    const myer = items[4]!;
    myer.identity_ok = identitySig(myer);
    const f = productConflicts(items);
    expect(f.has(myer.id)).toBe(false);
    expect(f.has(items[5]!.id)).toBe(true); // the other Myer page wasn't marked
    myer.mpn = 'WH1000XM5B';
    expect(productConflicts(items).has(myer.id)).toBe(true);
  });

  test('nothing to compare (no barcode, no model): no warning', () => {
    expect(productConflicts([row('JB Hi-Fi', 'Fancy Kettle'), row('Myer', 'Fancy Electric Kettle 1.7L')]).size).toBe(0);
    expect(conflictParts({ title: 'Fancy Kettle', gtin: null, mpn: null }, { title: 'Fancy Kettle', gtin: null, mpn: null })).toBeNull();
  });

  test('before adding: an XM5 page to the XM6 product warns, another XM6 page doesn’t', () => {
    const items = xm6().filter((i) => i.store !== 'Myer');
    expect(wouldConflict({ title: 'Sony WH-1000XM5 Headphones', gtin: null, mpn: null, url: 'https://x/new' }, items)).toBe('WH-1000XM5 here, WH-1000XM6 on the others');
    expect(wouldConflict({ title: 'Sony WH-1000XM6 Headphones Silver', gtin: null, mpn: null, url: 'https://x/new2' }, items)).toBeNull();
    expect(wouldConflict({ title: 'Anything', gtin: null, mpn: null }, [])).toBeNull();
  });

  test('a find for the XM6 product isn’t shaped by the XM5 pages: no XM5 title, no $399 reference price', () => {
    const items = xm6();
    items[4]!.price_cents = 39900; items[5]!.price_cents = 39900;
    const g = { id: 1, name: 'Sony WH-1000XM6', gtin: '4548736162624', mpn: null, created_at: '', auto_find: 1 };
    expect(profileOf(g, items).priceCents).toBe(39900);
    const p = profileOf(g, unflagged(items));
    expect(p.priceCents).toBe(50000);
    expect(p.titles.some((t) => t.includes('XM5'))).toBe(false);
  });
});
