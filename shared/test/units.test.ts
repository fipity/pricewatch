import { describe, expect, test } from 'vitest';
import { findDollarAmount, formatCents, parsePriceCents } from '../src/money.ts';
import { stockFromSchema, stockFromText } from '../src/stock.ts';
import { extractors } from '../src/registry.ts';

describe('parsePriceCents', () => {
  test.each([
    ['$1,299.00', 129900], ['1299', 129900], ['AU$15.99', 1599], ['15.99 AUD', 1599], ['$15\n.\n99', 1599],
    ['$ 49 . 95', 4995], ['0.5', 50], [12.3, 1230], [0, 0], ['$1,000,000', 100000000],
  ] as const)('%j → %i', (input, cents) => expect(parsePriceCents(input)).toBe(cents));
  test.each([[''], ['Price TBA'], [null], [undefined], [-1], [NaN]])('%j → undefined', (input) => expect(parsePriceCents(input)).toBeUndefined());
});

test('findDollarAmount needs a $ sign', () => {
  expect(findDollarAmount('Model 2026, now $49.95')).toBe(4995);
  expect(findDollarAmount('Model 2026')).toBeUndefined();
});

test('formatCents', () => {
  expect(formatCents(129900)).toBe('$1,299');
  expect(formatCents(1599)).toBe('$15.99');
  expect(formatCents(1500, 'USD')).toBe('USD 15');
});

describe('stock', () => {
  test.each([
    ['https://schema.org/InStock', 'in_stock'], ['http://schema.org/OutOfStock', 'out_of_stock'], ['SoldOut', 'out_of_stock'],
    ['LimitedAvailability', 'in_stock'], ['PreOrder', undefined], ['', undefined],
  ])('schema %s', (v, s) => expect(stockFromSchema(v)).toBe(s));
  test.each([
    ['Currently unavailable.', 'out_of_stock'], ['Unavailable Online', 'out_of_stock'], ['Add to Cart', 'in_stock'],
    ['Only 2 left in stock', 'in_stock'], ['Ways you can get it', undefined],
  ])('text %s', (v, s) => expect(stockFromText(v)).toBe(s));
});

test('each URL matches only its own site extractor', () => {
  const urls: Record<string, string> = {
    'amazon-au': 'https://www.amazon.com.au/dp/B0DPKLYCLK',
    jbhifi: 'https://www.jbhifi.com.au/products/x',
    goodguys: 'https://www.thegoodguys.com.au/x-123',
    officeworks: 'https://www.officeworks.com.au/shop/officeworks/p/x',
    bunnings: 'https://www.bunnings.com.au/x_p0123456',
  };
  for (const [id, url] of Object.entries(urls)) {
    expect(extractors.filter((e) => e.matches(new URL(url))).map((e) => e.id)).toEqual([id]);
  }
  expect(extractors.some((e) => e.matches(new URL('https://www.amazon.com/dp/B0DPKLYCLK')))).toBe(false);
  expect(extractors.some((e) => e.matches(new URL('https://notbunnings.com.au/x_p0123456')))).toBe(false);
});
