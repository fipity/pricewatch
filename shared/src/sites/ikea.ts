import { clean, hostIs } from '../dom.ts';
import { parsePriceCents } from '../money.ts';
import type { Extractor } from '../types.ts';
import { NO_GUESS, NOT_PRODUCT } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/** /au/en/p/<slug>-<article number>/ (an "s" before the number: a combination). Each colour and size has its own number. */
const PRODUCT = /^\/au\/en\/p\/[^/]+-s?\d{8}\/?$/;

/**
 * IKEA Australia. ikea.com serves every country: only /au/en/ is this store.
 * JSON-LD has the price, stock (it agreed with Add to bag on 6 pages,
 * 2026-12-06) and the article number.
 */
export const ikea: Extractor = {
  id: 'ikea',
  store: 'IKEA',
  matches: (url) => hostIs(url, 'ikea.com') && url.pathname.startsWith('/au/en/'),
  isProductUrl: (url) => PRODUCT.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.ikea.com/au/en/search/?q=${q(s)}`,
    cards: '[data-testid="plp-product-card"]',
    // "BILLY, Bookcase, white, 80x28x202 cm"
    title: (card) => clean(card.querySelector('a.plp-price-module__product-link')?.getAttribute('aria-label')),
    price: (card) => parsePriceCents(card.getAttribute('data-price')),
    isProductUrl: (url) => PRODUCT.test(url.pathname),
  }),
  extract(doc, url) {
    if (!PRODUCT.test(url.pathname)) return NOT_PRODUCT;
    return { isProduct: true, noGuess: [...NO_GUESS] };
  },
};
