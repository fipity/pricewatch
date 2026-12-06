import { hostIs } from '../dom.ts';
import { jsonLdNodes } from '../generic/jsonld.ts';
import type { Extractor } from '../types.ts';
import { NO_GUESS, NOT_PRODUCT, priceAt } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/** Products are /<slug>: one path segment, like category pages, so the page decides. */
const ONE_SEGMENT = /^\/[a-z0-9-]+\/?$/;
const NOT_PRODUCTS = /^\/(catalogsearch|customer|checkout|cart|pricematch|stores?|brands?|cms|blog)\b/;

/**
 * Camera House (Magento). JSON-LD has the price you pay, stock and barcode;
 * a page is a product only when it has Product JSON-LD (category pages share
 * the URL shape). The struck price beside it (its markup calls it
 * "before-cashback") is the was price; cashback is a separate claim from the
 * brand, so it never lowers the price here. Search is Searchspring.
 */
export const cameraHouse: Extractor = {
  id: 'camerahouse',
  store: 'Camera House',
  matches: (url) => hostIs(url, 'camerahouse.com.au'),
  isProductUrl: (url) => ONE_SEGMENT.test(url.pathname) && !NOT_PRODUCTS.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.camerahouse.com.au/catalogsearch/result/?q=${q(s)}`,
    cards: 'li.ss__result',
    title: 'a.product-item-link',
    price: '.ss__result__price',
    isProductUrl: (url) => ONE_SEGMENT.test(url.pathname) && !NOT_PRODUCTS.test(url.pathname),
  }),
  extract(doc, url) {
    if (!ONE_SEGMENT.test(url.pathname) || NOT_PRODUCTS.test(url.pathname)) return NOT_PRODUCT;
    if (!jsonLdNodes(doc).some((n) => n['@type'] === 'Product')) return NOT_PRODUCT;
    return { isProduct: true, noGuess: [...NO_GUESS], wasPriceCents: priceAt(doc, '.product-info-price .before-cashback-price .price') };
  },
};
