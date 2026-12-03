import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { buttonStock, priceAt } from './_helpers.ts';

/**
 * Anaconda. Products are /en-au/p/<slug>[/<sku>]. Microdata has the full price
 * and GTIN; the CLUB price is members-only and ignored. No availability in the
 * markup, so stock comes from the main "Add to Cart".
 */
export const anaconda: Extractor = {
  id: 'anaconda',
  store: 'Anaconda',
  matches: (url) => hostIs(url, 'anacondastores.com'),
  extract(doc, url) {
    if (!/^\/(en-au\/)?p\//.test(url.pathname)) return null;
    return { isProduct: true, priceCents: priceAt(doc, '.price.price-standard'), stock: buttonStock(doc, '#addToCart') };
  },
};
