import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { buttonStock, priceAt } from './_helpers.ts';

/**
 * Costco Australia. No JSON-LD. Prices are shown without logging in. A discounted
 * item shows "Online Price $599.98, Less $200, Your Price $399.98": Your Price is
 * the price, Online Price the was-price. Stock comes from the main add-to-cart.
 */
export const costco: Extractor = {
  id: 'costco',
  store: 'Costco',
  matches: (url) => hostIs(url, 'costco.com.au'),
  extract(doc, url) {
    if (!/\/p\/\d+/.test(url.pathname)) return null;
    const panel = doc.querySelector('sip-product-price-panel .product-detail');
    const discounted = panel?.querySelector('.price-after-discount');
    return {
      isProduct: true,
      priceCents: discounted ? priceAt(discounted, '.you-pay-value') : priceAt(panel, '.price-value'),
      wasPriceCents: discounted ? priceAt(panel, '.price-original .price-value') : undefined,
      stock: buttonStock(doc, '#add-to-cart-button'),
    };
  },
};
