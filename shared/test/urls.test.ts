import { describe, expect, test } from 'vitest';
import { browseOnlyStore, normaliseUrl, sameListing } from '../src/urls.ts';
import { extractorFor } from '../src/registry.ts';

// Recognising a tracked listing's page as you browse (phase 16).
describe('sameListing', () => {
  const stored = (u: string) => normaliseUrl(u);

  test('eBay: the page from a search result carries its own parameters', () => {
    const ebay = stored('https://www.ebay.com.au/itm/123456789012');
    expect(sameListing(ebay, 'https://www.ebay.com.au/itm/123456789012?_trkparms=amclksrc%3DITM&_trksid=p4375194.c101800&hash=item1cbe#vi-desc')).toBe(true);
    expect(sameListing(ebay, 'https://www.ebay.com.au/itm/123456789013?_trkparms=x')).toBe(false);
  });

  test('a trailing slash either way; www or not; tracking parameters and #hash', () => {
    const kogan = stored('https://www.kogan.com/au/buy/kogan-50-4k-tv/');
    expect(sameListing(kogan, 'https://www.kogan.com/au/buy/kogan-50-4k-tv')).toBe(true);
    expect(sameListing(kogan, 'https://kogan.com/au/buy/kogan-50-4k-tv/?utm_source=x#reviews')).toBe(true);
    expect(sameListing(stored('https://www.bigw.com.au/product/x/p/123'), 'https://www.bigw.com.au/product/x/p/123/')).toBe(true);
    expect(sameListing(kogan, 'https://www.kogan.com/au/buy/kogan-55-4k-tv/')).toBe(false);
    expect(sameListing(kogan, 'https://www.dicksmith.com.au/au/buy/kogan-50-4k-tv/')).toBe(false);
  });

  test('a variant is its own listing: exact when stored with one; a ?variant= page isn\'t the plain listing', () => {
    const blue = stored('https://shop.example.com.au/products/mug?variant=111');
    expect(sameListing(blue, 'https://shop.example.com.au/products/mug?variant=111&utm_source=x')).toBe(true);
    expect(sameListing(blue, 'https://shop.example.com.au/products/mug?variant=222')).toBe(false);
    expect(sameListing(blue, 'https://shop.example.com.au/products/mug')).toBe(false);
    expect(sameListing(stored('https://shop.example.com.au/products/mug'), 'https://shop.example.com.au/products/mug?variant=222')).toBe(false);
  });

  test('Amazon: by ASIN, whatever the path around it', () => {
    const a = stored('https://www.amazon.com.au/Some-Thing/dp/B0ABCDEFGH/ref=sr_1_1?keywords=x');
    expect(sameListing(a, 'https://www.amazon.com.au/gp/product/B0ABCDEFGH?psc=1')).toBe(true);
    expect(sameListing(a, 'https://www.amazon.com.au/dp/B0ZZZZZZZZ')).toBe(false);
  });

  test('not a URL: no match', () => {
    expect(sameListing('https://www.kogan.com/x', 'about:blank')).toBe(false);
    expect(sameListing('nope', 'https://www.kogan.com/x')).toBe(false);
  });
});

describe('stores that block the server', () => {
  test('by domain, subdomains included', () => {
    expect(browseOnlyStore('www.harveynorman.com.au')?.store).toBe('Harvey Norman');
    expect(browseOnlyStore('m.ebay.com.au')?.store).toBe('eBay');
    expect(browseOnlyStore('kogan.com')?.store).toBe('Kogan');
    expect(browseOnlyStore('notkogan.com')).toBeUndefined();
    expect(browseOnlyStore('www.jbhifi.com.au')).toBeUndefined();
  });
});

describe('round 5 stores', () => {
  test('Petbarn sizes are separate listings; the size-less page is none of them', () => {
    const base = 'https://www.petbarn.com.au/p/advance-high-protein-chicken-adult-dog-food';
    expect(sameListing(`${base}/150910`, `${base}/150910?utm_source=x`)).toBe(true);
    expect(sameListing(`${base}/150910`, `${base}/150909`)).toBe(false);
    expect(sameListing(`${base}/150910`, base)).toBe(false);
  });

  test('Repco and Autobarn: one product under several category paths is one listing (/p/<code>)', () => {
    expect(normaliseUrl('https://www.repco.com.au/oils-fluids/engine-oil/penrite-hpr-5-5l-hpr05005/p/A8801399?kwSearch=HPR05005')).toBe('https://www.repco.com.au/p/A8801399');
    expect(normaliseUrl('https://autobarn.com.au/ab/Autobarn-Category/Shop-our-Full-Range-by-Brand-at-Autobarn/Penrite/Penrite-5W-30-10L/p/OA04724?queryID=x')).toBe('https://autobarn.com.au/ab/p/OA04724');
    expect(sameListing('https://autobarn.com.au/ab/p/OA04724', 'https://autobarn.com.au/ab/Autobarn-Category/Oils/Engine-Oil/Penrite-5W-30-10L/p/OA04724')).toBe(true);
    expect(sameListing('https://autobarn.com.au/ab/p/OA04724', 'https://autobarn.com.au/ab/Autobarn-Category/Oils/Penrite-5W-30-20L/p/OA00163')).toBe(false);
    expect(normaliseUrl('https://www.bcf.com.au/p/shimano-sahara-spinning-combo/M675700.html')).toBe('https://www.bcf.com.au/p/shimano-sahara-spinning-combo/M675700.html');
  });

  test('IKEA and Spotlight: only the Australian site is the store', () => {
    expect(extractorFor(new URL('https://www.ikea.com/au/en/p/billy-bookcase-white-10616564/'))?.id).toBe('ikea');
    expect(extractorFor(new URL('https://www.ikea.com/us/en/p/billy-bookcase-white-10522046/'))).toBeUndefined();
    expect(extractorFor(new URL('https://www.spotlightstores.com/en-nz/p/brother-jv1400-sewing-machine/BP80386651-white-pink'))).toBeUndefined();
  });

  test('Kathmandu sizes: ?variant= is its own listing; the colour page isn\'t a size', () => {
    const page = 'https://www.kathmandu.com.au/products/andulo-mns-rain-jacket-v3-black';
    expect(sameListing(`${page}?variant=45479916601521`, `${page}?variant=45479914340529`)).toBe(false);
    expect(sameListing(page, `${page}?variant=45479916601521`)).toBe(false);
  });
});
