import { stockFromText } from '../stock.ts';
import { clean, hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';

/**
 * Officeworks. JSON-LD has price and GTIN, but its availability says InStock even
 * when the page shows "Unavailable Online", so stock comes from the buy button.
 */
export const officeworks: Extractor = {
  id: 'officeworks',
  store: 'Officeworks',
  matches: (url) => hostIs(url, 'officeworks.com.au'),
  extract(doc, url) {
    if (!url.pathname.includes('/p/')) return null;
    const buy = clean(doc.querySelector('[class*="AddButtonWrapper"]')?.textContent);
    let stock = stockFromText(buy);
    if (!stock && /notify me when available/i.test(clean(doc.querySelector('[class*="NotifyMeButton"]')?.textContent))) stock = 'out_of_stock';
    return { isProduct: true, stock };
  },
};
