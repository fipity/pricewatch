import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { NO_GUESS, NOT_PRODUCT, priceAt } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

const PRODUCT = /^\/product\/\d+\//;

/**
 * Priceline Pharmacy. Products are /product/<id>/<slug>; JSON-LD has the price
 * everyone pays and the stock. A sale shows "Was $30.00 / Now $15.00": the was
 * price is read from the page. Pulse Rewards offers are extras, not the price.
 */
export const priceline: Extractor = {
  id: 'priceline',
  store: 'Priceline',
  matches: (url) => hostIs(url, 'priceline.com.au'),
  isProductUrl: (url) => PRODUCT.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.priceline.com.au/search/${q(s)}`,
    cards: 'pl-product-grid-item',
    title: 'h4 a',
    // The "NOW" side of the card (the left side is the WAS price).
    price: '.right-price',
    isProductUrl: (url) => PRODUCT.test(url.pathname),
  }),
  extract(doc, url) {
    if (!PRODUCT.test(url.pathname)) return NOT_PRODUCT;
    return { isProduct: true, noGuess: [...NO_GUESS], wasPriceCents: priceAt(doc, '.was-price-sticker') };
  },
};
