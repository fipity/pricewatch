import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { NOT_PRODUCT, priceAt } from './_helpers.ts';

/**
 * Scorptec. Products live at /product/<category>/<subcategory>/<id>-<slug>;
 * /product/<category>/<subcategory> is a listing whose many "Add to cart" grid
 * cards fool the generic heuristics, so anything else under /product is not a
 * product. JSON-LD has price, stock and GTIN; the visible price is a fallback.
 */
export const scorptec: Extractor = {
  id: 'scorptec',
  store: 'Scorptec',
  matches: (url) => hostIs(url, 'scorptec.com.au'),
  extract(doc, url) {
    if (!url.pathname.startsWith('/product/')) return null;
    if (!/^\/product\/[^/]+\/[^/]+\/\d+-[^/]+/.test(url.pathname)) return NOT_PRODUCT;
    return { isProduct: true, priceCents: priceAt(doc, '.product-page-price.product-main-price') };
  },
};
