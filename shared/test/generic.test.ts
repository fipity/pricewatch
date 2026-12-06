import { describe, expect, test } from 'vitest';
import { extractFixture } from './helpers.ts';

describe('generic chain', () => {
  test('JSON-LD in @graph: AUD offer, priceSpecification sale and strikethrough price', () => {
    const r = extractFixture('generic/jsonld-graph');
    expect(r).toMatchObject({ ok: true, extractor: 'generic', store: 'shop.example.com.au' });
    expect(r.product).toMatchObject({
      title: 'Barista Espresso Machine', priceCents: 54950, wasPriceCents: 69900, currency: 'AUD', stock: 'in_stock',
      gtin: '9300000000017', mpn: 'BES870', brand: 'Breville', sku: 'E-1',
      imageUrl: 'https://shop.example.com.au/img/espresso.jpg', canonicalUrl: 'https://shop.example.com.au/p/espresso-machine',
    });
    expect(r.sources.priceCents).toBe('jsonld');
  });

  test('JSON-LD ProductGroup uses the first variant offer; bad JSON-LD is ignored', () => {
    const r = extractFixture('generic/jsonld-productgroup');
    expect(r.ok).toBe(true);
    expect(r.product).toMatchObject({ title: 'Plain Tee', priceCents: 2500, stock: 'out_of_stock' });
  });

  test('microdata', () => {
    const r = extractFixture('generic/microdata');
    expect(r.ok).toBe(true);
    expect(r.product).toMatchObject({
      title: 'Cordless Kettle 1.7L', priceCents: 129900, currency: 'AUD', stock: 'out_of_stock',
      gtin: '9312345678907', brand: 'Kettly', imageUrl: 'https://micro.example.com/media/kettle.png',
    });
    expect(r.sources.priceCents).toBe('microdata');
  });

  test('microdata: a breadcrumb inside the Product scope doesn’t name the product (au.tommy.com read "Home")', () => {
    const r = extractFixture('generic/tommy-tshirt');
    expect([r.product.title, r.sources.title, r.product.priceCents]).toEqual(['Logo Interlock Knit Boxy T-Shirt', 'microdata', 6995]);
  });

  test('OpenGraph product meta tags', () => {
    const r = extractFixture('generic/meta-tags');
    expect(r.ok).toBe(true);
    expect(r.product).toMatchObject({
      title: 'Desk Lamp', priceCents: 3995, wasPriceCents: 5995, stock: 'in_stock',
      imageUrl: 'https://cdn.example.net/lamp.jpg', canonicalUrl: 'https://meta.example.net/products/lamp',
    });
    expect(r.sources.priceCents).toBe('meta');
  });

  test('heuristics: split spans, was price, skips header/shipping/afterpay/per-unit prices', () => {
    const r = extractFixture('generic/heuristics');
    expect(r.ok).toBe(true);
    expect(r.product).toMatchObject({
      title: 'Track Bike Pump', priceCents: 4995, wasPriceCents: 7900, stock: 'in_stock',
      imageUrl: 'https://tiny.example.org/img/pump.jpg', canonicalUrl: 'https://tiny.example.org/item/bike-pump',
    });
    expect(r.sources.priceCents).toBe('heuristic');
  });

  test('a page that is not a product', () => {
    const r = extractFixture('generic/not-product');
    expect(r).toMatchObject({ ok: false, error: 'not_product' });
  });

  test('a product page with no price', () => {
    const r = extractFixture('generic/no-price');
    expect(r).toMatchObject({ ok: false, error: 'price_not_found' });
    expect(r.product.title).toBe('Coming Soon Console');
    expect(r.product.stock).toBe('unknown');
  });
});
