import { clean, hostIs } from '../dom.ts';
import { findDollarAmount } from '../money.ts';
import type { Extractor } from '../types.ts';
import { priceAt } from './_helpers.ts';

/**
 * Appliances Online. JSON-LD has price, stock and GTIN. The RRP is only in the
 * page, as "$64 (12%) off RRP of $549" under the price.
 */
export const appliancesOnline: Extractor = {
  id: 'appliancesonline',
  store: 'Appliances Online',
  matches: (url) => hostIs(url, 'appliancesonline.com.au'),
  extract(doc, url) {
    if (!url.pathname.startsWith('/product/')) return null;
    const details = doc.querySelector('aol-product-price-details');
    const rrp = clean(details?.textContent).match(/RRP of (\$[\d,.]+)/)?.[1];
    return { isProduct: true, priceCents: priceAt(details, '.aol-product-price, .product-details-price'), wasPriceCents: rrp ? findDollarAmount(rrp) : undefined };
  },
};
