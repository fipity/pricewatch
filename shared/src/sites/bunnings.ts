import { stockFromText } from '../stock.ts';
import { clean, hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';

/**
 * Bunnings. JSON-LD has price, brand and item number but no availability, and
 * stock is per store and postcode. Without a location we can only tell whether
 * the page offers "Add to Cart" (in stock online) or says it's unavailable.
 */
export const bunnings: Extractor = {
  id: 'bunnings',
  store: 'Bunnings',
  matches: (url) => hostIs(url, 'bunnings.com.au'),
  extract(doc, url) {
    if (!/_p\d+/.test(url.pathname)) return null;
    const buttons = [...doc.querySelectorAll('button')].map((b) => clean(b.textContent));
    const button = buttons.find((t) => /add to cart|add to trolley|unavailable|out of stock|sold out/i.test(t));
    return { isProduct: true, stock: stockFromText(button) };
  },
};
