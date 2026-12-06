import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { NO_GUESS, NOT_PRODUCT } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

const PRODUCT = /^\/product\/[^/]+\/?$/;

/**
 * Sydney Tools. Products are /product/<slug>; JSON-LD has the price, stock
 * (it agreed with Add To Cart on 7 pages, 2026-12-06) and the model number.
 */
export const sydneyTools: Extractor = {
  id: 'sydneytools',
  store: 'Sydney Tools',
  matches: (url) => hostIs(url, 'sydneytools.com.au'),
  isProductUrl: (url) => PRODUCT.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://sydneytools.com.au/search?p=1&q=${q(s)}`,
    cards: '.product-list .product-card',
    title: (card) => card.querySelector('.product-card-name')?.getAttribute('title'),
    price: '.price',
    isProductUrl: (url) => PRODUCT.test(url.pathname),
  }),
  extract(doc, url) {
    if (!PRODUCT.test(url.pathname)) return NOT_PRODUCT;
    return { isProduct: true, noGuess: [...NO_GUESS] };
  },
};
