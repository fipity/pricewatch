import { findDollarAmount } from '../money.ts';
import { stockFromText } from '../stock.ts';
import { clean, hostIs, text } from '../dom.ts';
import type { Extractor } from '../types.ts';

/**
 * The Good Guys (Shopify). JSON-LD carries price, stock, GTIN and the ticket
 * ("was") price. DOM fallbacks use their data-testid hooks.
 */
export const goodGuys: Extractor = {
  id: 'goodguys',
  store: 'The Good Guys',
  matches: (url) => hostIs(url, 'thegoodguys.com.au'),
  extract(doc) {
    const priceEl = doc.querySelector('[data-testid="sticky-price-section"], [class*="priceWithBadgeWrapper"]');
    const ticket = text(doc, '[data-testid="ticket-slashed-price"]');
    const button = [...doc.querySelectorAll('button')].map((b) => clean(b.textContent)).find((t) => /add to cart|sold out|out of stock|unavailable/i.test(t));
    return {
      priceCents: priceEl ? findDollarAmount(clean(priceEl.textContent)) : undefined,
      wasPriceCents: ticket ? findDollarAmount(ticket) : undefined,
      stock: stockFromText(button),
    };
  },
};
