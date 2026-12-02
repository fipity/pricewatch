import { describe, expect, test } from 'vitest';
import { normGtin, normMpn, suggestGroups, titleSimilarity, tokens } from '../src/match.ts';
import type { GroupRow, ItemRow } from '../src/repo.ts';

const g = (id: number, name: string, gtin: string | null = null, mpn: string | null = null) => ({ id, name, gtin, mpn }) as GroupRow;
const it = (id: number, groupId: number, title: string, url: string, gtin: string | null = null, mpn: string | null = null) =>
  ({ id, group_id: groupId, title, url, gtin, mpn }) as ItemRow;

describe('normalising', () => {
  test('GTINs compare equal across UPC/EAN padding', () => {
    expect(normGtin('0810037291247')).toBe(normGtin('810037291247'));
    expect(normGtin('00810037291247')).toBe('810037291247');
    expect(normGtin('123')).toBe('');
    expect(normGtin(null)).toBe('');
  });
  test('model numbers ignore case and punctuation; short numbers are ignored', () => {
    expect(normMpn('GA05662-AU')).toBe('GA05662AU');
    expect(normMpn('ga05662 au')).toBe('GA05662AU');
    expect(normMpn('123')).toBe('');
    expect(normMpn('12345')).toBe('');
  });
  test('tokens keep sizes together and drop filler', () => {
    expect([...tokens('Samsung 65" QN90D Neo QLED 4K TV (2024) - Buy Online')]).toEqual(['samsung', '65in', 'qn90d', 'neo', 'qled', '4k', 'tv', '2024']);
    expect(tokens('Ryobi 18V ONE+ 2.0Ah Battery').has('18v')).toBe(true);
  });
});

describe('title similarity', () => {
  test('same product across stores scores high, a sibling model scores low', () => {
    const jb = 'Google TV Streamer 4K (Porcelain)';
    expect(titleSimilarity(jb, 'Google TV Streamer 4K - Porcelain')).toBeGreaterThan(0.9);
    expect(titleSimilarity(jb, 'Google TV Streamer')).toBeGreaterThan(0.55);
    expect(titleSimilarity('Samsung 65" QN90D Neo QLED 4K TV', 'Samsung 55" QN90D Neo QLED 4K TV')).toBe(0);
    expect(titleSimilarity('Samsung 65" QN90D Neo QLED 4K TV', 'Samsung QN90D 65 inch Neo QLED 4K Smart TV')).toBeGreaterThan(0.8);
    expect(titleSimilarity('Ryobi 18V ONE+ 4.0Ah Battery', 'Ryobi 18V ONE+ 2.0Ah Battery')).toBe(0);
    expect(titleSimilarity('Ryobi 18V ONE+ 4.0Ah Battery', 'Ryobi ONE+ 18V 4.0 Ah Lithium Battery')).toBeGreaterThan(0.7);
    expect(titleSimilarity('Dyson V15 Detect', 'Breville Barista Express')).toBe(0);
  });
});

describe('suggestGroups', () => {
  const groups = [g(1, 'Google TV Streamer 4K', '810037291247', 'GA05662-AU'), g(2, 'Ryobi 18V ONE+ 4.0Ah Battery', null, 'RB18L40'), g(3, 'Apple AirPods Pro (2nd generation)')];
  const byGroup = new Map([
    [1, [it(1, 1, 'Google TV Streamer 4K', 'https://www.jbhifi.com.au/products/gts', '810037291247')]],
    [2, [it(2, 2, 'Ryobi 18V ONE+ 4.0Ah Battery RB18L40', 'https://www.bunnings.com.au/ryobi-rb18l40')]],
    [3, [it(3, 3, 'Apple AirPods Pro (2nd generation) with MagSafe Case (USB-C)', 'https://www.thegoodguys.com.au/airpods', '0195949052484')]],
  ]);
  test('GTIN beats everything, with padding differences', () => {
    expect(suggestGroups({ title: 'Totally different name', gtin: '0810037291247' }, groups, byGroup)).toEqual([{ groupId: 1, reason: 'gtin', score: 1 }]);
  });
  test('model number from the group, or found in another listing title', () => {
    expect(suggestGroups({ title: 'Streamer', mpn: 'ga05662au' }, groups, byGroup)[0]).toMatchObject({ groupId: 1, reason: 'mpn' });
    expect(suggestGroups({ title: 'ONE+ battery', mpn: 'RB18L40' }, groups, byGroup)[0]).toMatchObject({ groupId: 2, reason: 'mpn' });
    expect(suggestGroups({ title: 'Ryobi RB18L40 18V 4Ah battery pack' }, groups, byGroup)[0]).toMatchObject({ groupId: 2, reason: 'mpn' });
  });
  test('similar title when there are no identifiers', () => {
    const s = suggestGroups({ title: 'AirPods Pro 2nd Generation USB-C' }, groups, byGroup);
    expect(s[0]).toMatchObject({ groupId: 3, reason: 'title' });
  });
  test('different barcodes veto a title match; nothing similar gives nothing', () => {
    expect(suggestGroups({ title: 'Apple AirPods Pro (2nd generation) with MagSafe Case (Lightning)', gtin: '0194253397199' }, groups, byGroup)).toEqual([]);
    expect(suggestGroups({ title: 'Breville Barista Express' }, groups, byGroup)).toEqual([]);
  });
  test('a listing never matches its own group by its own URL', () => {
    expect(suggestGroups({ title: 'Google TV Streamer 4K', url: 'https://www.jbhifi.com.au/products/gts' }, groups, byGroup)).toEqual([]);
  });
});
