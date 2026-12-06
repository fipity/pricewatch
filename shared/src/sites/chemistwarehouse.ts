import { clean, hostIs } from '../dom.ts';
import { findDollarAmount } from '../money.ts';
import type { Extractor } from '../types.ts';
import { cardAround, NO_GUESS, NOT_PRODUCT } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

const PRODUCT = /^\/buy\/\d+\//;

/**
 * Chemist Warehouse. Products are /buy/<id>/<slug>; JSON-LD has the price and
 * stock (it agreed with the Add to cart button on 12 pages, 2026-12-06). The
 * page shows "Don't Pay RRP $40.99" under the price: the RRP is the was price.
 * Its search doesn't find barcodes (checked live).
 */
export const chemistWarehouse: Extractor = {
  id: 'chemistwarehouse',
  store: 'Chemist Warehouse',
  matches: (url) => hostIs(url, 'chemistwarehouse.com.au'),
  isProductUrl: (url) => PRODUCT.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.chemistwarehouse.com.au/search?query=${q(s)}`,
    // Cards have no wrapper class of their own: the block around each title link that holds its button.
    cards: (doc) => [...doc.querySelectorAll('p > a[href*="/buy/"]')].map((a) => cardAround(a, 'button')).filter((c): c is Element => !!c),
    // The name is the card's link text (a badge's alt text, "Half price RRP", isn't).
    title: (card) => card.querySelector('p > a[href*="/buy/"]')?.textContent,
    price: 'p[data-cy="dollar-string"]',
    isProductUrl: (url) => PRODUCT.test(url.pathname),
  }),
  extract(doc, url) {
    if (!PRODUCT.test(url.pathname)) return NOT_PRODUCT;
    const rrp = [...doc.querySelectorAll('p')].map((p) => clean(p.textContent)).find((t) => /^Don.t Pay RRP \$/i.test(t));
    return { isProduct: true, noGuess: [...NO_GUESS], wasPriceCents: rrp ? findDollarAmount(rrp) : undefined };
  },
};
