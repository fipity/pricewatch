import { stockFromText } from '../stock.ts';
import { clean, hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { cardSearch, q } from './_search.ts';

/**
 * Officeworks. JSON-LD has price and GTIN, but its availability says InStock even
 * when the page shows "Unavailable Online", so stock comes from the buy button.
 */
export const officeworks: Extractor = {
  id: 'officeworks',
  store: 'Officeworks',
  matches: (url) => hostIs(url, 'officeworks.com.au'),
  isProductUrl: (url) => url.pathname.includes('/p/'),
  search: cardSearch({
    gtin: true, // a barcode search finds the product (checked 2026-12-04)
    url: (s) => `https://www.officeworks.com.au/shop/officeworks/search?q=${q(s)}`,
    cards: '[data-ref^="product-tile-"]',
    title: '[data-ref^="product-name-"]',
    price: '[class*="ProductTileV2styles__Price-"]',
    isProductUrl: (url) => url.pathname.includes('/p/'),
  }),
  extract(doc, url) {
    if (!url.pathname.includes('/p/')) return null;
    const buy = clean(doc.querySelector('[class*="AddButtonWrapper"]')?.textContent);
    let stock = stockFromText(buy);
    if (!stock && /notify me when available/i.test(clean(doc.querySelector('[class*="NotifyMeButton"]')?.textContent))) stock = 'out_of_stock';
    return { isProduct: true, stock };
  },
};
