import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { NOT_PRODUCT, priceAt } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/**
 * Scorptec. Products live at /product/<category>/<subcategory>/<id>-<slug>;
 * /product/<category>/<subcategory> is a listing whose many "Add to cart" grid
 * cards fool the generic heuristics, so anything else under /product is not a
 * product. JSON-LD has price, stock and GTIN; the visible price is a fallback.
 * A sale shows "109 / 12 / 97": last price, saving, price (`.product-last-price`).
 */
export const scorptec: Extractor = {
  id: 'scorptec',
  store: 'Scorptec',
  matches: (url) => hostIs(url, 'scorptec.com.au'),
  isProductUrl: (url) => /^\/product\/[^/]+\/[^/]+\/\d+-[^/]+/.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.scorptec.com.au/search?q=${q(s)}`,
    cards: '.product-list-detail[data-type="item"]',
    title: '.detail-product-title',
    price: '.detail-product-price',
    isProductUrl: (url) => /^\/product\/[^/]+\/[^/]+\/\d+-[^/]+/.test(url.pathname),
  }),
  extract(doc, url) {
    if (!url.pathname.startsWith('/product/')) return null;
    if (!/^\/product\/[^/]+\/[^/]+\/\d+-[^/]+/.test(url.pathname)) return NOT_PRODUCT;
    const box = doc.querySelector('.product-page-price-wrapper');
    return { isProduct: true, priceCents: priceAt(box, '.product-main-price'), wasPriceCents: priceAt(box, '.product-last-price') };
  },
};
