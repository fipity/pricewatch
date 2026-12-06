import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { NO_GUESS, NOT_PRODUCT, priceAt } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/** /ab/<categories>/p/<code>; one product sits under several category paths (normaliseUrl: /ab/p/<code>). */
const PRODUCT = /^\/ab\/(?:.+\/)?p\/[A-Za-z0-9-]+\/?$/;

/**
 * Autobarn. JSON-LD has the price, stock (it agreed with Add to Cart on 8
 * pages, 2026-12-06) and part number; a sale shows the old price struck
 * through under the price.
 */
export const autobarn: Extractor = {
  id: 'autobarn',
  store: 'Autobarn',
  matches: (url) => hostIs(url, 'autobarn.com.au'),
  isProductUrl: (url) => PRODUCT.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://autobarn.com.au/ab/search?text=${q(s)}`,
    cards: '.listing-product-tile',
    title: 'span.line-clamp-2',
    price: 'div.text-lg.font-bold',
    isProductUrl: (url) => PRODUCT.test(url.pathname) && !/gift/i.test(url.pathname),
  }),
  extract(doc, url) {
    if (!PRODUCT.test(url.pathname) || /gift/i.test(url.pathname)) return NOT_PRODUCT;
    return { isProduct: true, noGuess: [...NO_GUESS], wasPriceCents: priceAt(doc, '.mb-4 > div.line-through') };
  },
};
