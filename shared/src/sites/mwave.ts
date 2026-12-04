import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { priceAt } from './_helpers.ts';

/**
 * Mwave (Shopify). JSON-LD has price, stock and MPN. A sale shows the regular
 * price struck through in the standard Shopify price block (`.price--on-sale`);
 * not yet seen on a real sale page.
 */
export const mwave: Extractor = {
  id: 'mwave',
  store: 'Mwave',
  matches: (url) => hostIs(url, 'mwave.com.au'),
  isProductUrl: (url) => url.pathname.startsWith('/products/'),
  // No search: its results page draws nothing for the server's browser, and the
  // store's suggest endpoint answered a model number with an unrelated product
  // (probed 2026-12-04).
  extract(doc, url) {
    if (!url.pathname.startsWith('/products/')) return null;
    const onSale = doc.querySelector('product-info .price--on-sale, .product__info-wrapper .price--on-sale, main .price--on-sale');
    return { isProduct: true, wasPriceCents: onSale ? priceAt(onSale, '.price-item--regular') : undefined };
  },
};
