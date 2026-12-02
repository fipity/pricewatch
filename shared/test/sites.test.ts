import { describe, expect, test } from 'vitest';
import { extractFixture } from './helpers.ts';

// Saved, trimmed pages from each store (see tools/capture-fixture.mjs).
// Expected values were read off the live pages when they were captured.
const cases = [
  { fixture: 'amazon-instock', extractor: 'amazon-au', store: 'Amazon AU', title: /^LISEN 2 Pack 240W USB C/, price: 1599, was: 1999, stock: 'in_stock', sku: 'B0DPKLYCLK' },
  { fixture: 'amazon-sale', extractor: 'amazon-au', store: 'Amazon AU', title: /^BlueAnt X2i/, price: 4900, was: 14900, stock: 'in_stock', sku: 'B0BN28MBJ1', mpn: 'X2i', brand: 'BlueAnt' },
  { fixture: 'amazon-lego', extractor: 'amazon-au', store: 'Amazon AU', title: /^LEGO Classic Medium Creative Brick Box/, price: 3895, was: 4999, stock: 'in_stock', sku: 'B00NVDP3ZU', mpn: '10696', brand: 'LEGO' },
  { fixture: 'jbhifi-instock', extractor: 'jbhifi', store: 'JB Hi-Fi', title: /^Google TV Streamer 4K$/, price: 15900, was: 21900, stock: 'in_stock', gtin: '810037291247' },
  { fixture: 'jbhifi-headphones', extractor: 'jbhifi', store: 'JB Hi-Fi', title: /^Sony 1000X THE COLLEXION/, price: 79900, was: undefined, stock: 'in_stock', gtin: '4548736171305' },
  { fixture: 'goodguys-sale', extractor: 'goodguys', store: 'The Good Guys', title: /^Lenovo Legion 34W-2c/, price: 34900, was: 69900, stock: 'in_stock', gtin: '199273914807' },
  { fixture: 'goodguys-airfryer', extractor: 'goodguys', store: 'The Good Guys', title: /^Philips 3000 Series XXL/, price: 14800, was: 19900, stock: 'in_stock', gtin: '8720389034343' },
  { fixture: 'officeworks-instock', extractor: 'officeworks', store: 'Officeworks', title: /^Fellowes LX820/, price: 2100, was: undefined, stock: 'in_stock', gtin: '043859800070' },
  { fixture: 'officeworks-oos', extractor: 'officeworks', store: 'Officeworks', title: /^Lenovo 27" QHD 180Hz/, price: 16900, was: undefined, stock: 'out_of_stock', mpn: '68F3GACBAU' },
  { fixture: 'bunnings-drill', extractor: 'bunnings', store: 'Bunnings', title: /^Ryobi 18V ONE\+ Drill Driver/, price: 9998, was: undefined, stock: 'in_stock', sku: '0715241' },
  { fixture: 'bunnings-bbq', extractor: 'bunnings', store: 'Bunnings', title: /^Jumbuck 4 Burner Delta Flat BBQ$/, price: 19900, was: undefined, stock: 'in_stock', sku: '0577640' },
] as const;

describe.each(cases)('$fixture', (c) => {
  const r = extractFixture(c.fixture);
  test('extracts a product', () => {
    expect(r.ok).toBe(true);
    expect(r.extractor).toBe(c.extractor);
    expect(r.store).toBe(c.store);
  });
  test('title, price, was price, stock', () => {
    expect(r.product.title).toMatch(c.title);
    expect(r.product.priceCents).toBe(c.price);
    expect(r.product.wasPriceCents).toBe(c.was);
    expect(r.product.stock).toBe(c.stock);
    expect(r.product.currency).toBe('AUD');
  });
  test('identifiers, image and canonical URL', () => {
    if ('gtin' in c) expect(r.product.gtin).toBe(c.gtin);
    if ('sku' in c) expect(r.product.sku).toBe(c.sku);
    if ('mpn' in c) expect(r.product.mpn).toBe(c.mpn);
    if ('brand' in c) expect(r.product.brand).toBe(c.brand);
    expect(r.product.imageUrl).toMatch(/^https:\/\//);
    expect(r.product.canonicalUrl).toMatch(/^https:\/\/www\./);
    expect(r.product.canonicalUrl).not.toContain('?');
  });
});

describe('stock comes from the main product, not carousels', () => {
  test('Bunnings: stock is read from the main buy button', () => {
    const r = extractFixture('bunnings-drill');
    expect(r.sources.stock).toBe('site');
  });
  test('Bunnings: without the main button, carousel Add to Cart buttons do not count', async () => {
    const { loadFixture } = await import('./helpers.ts');
    const { extract } = await import('../src/index.ts');
    const { doc, url } = loadFixture('bunnings-drill');
    const buttons = [...doc.querySelectorAll('button')].filter((b) => /add to cart/i.test(b.textContent ?? ''));
    expect(buttons.length).toBeGreaterThan(2); // the main one plus carousel ones
    buttons[0]!.textContent = 'Currently unavailable';
    expect(extract(doc, url).product.stock).toBe('out_of_stock');
    buttons[0]!.remove();
    expect(extract(doc, url).product.stock).toBe('unknown');
  });
  test('The Good Guys: uses the add-to-cart-button test id', () => {
    const r = extractFixture('goodguys-sale');
    expect(r.product.stock).toBe('in_stock');
  });
});
