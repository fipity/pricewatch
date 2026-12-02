import { findDollarAmount } from '../money.ts';
import { stockFromText } from '../stock.ts';
import { clean, hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';

/**
 * JB Hi-Fi (Shopify). JSON-LD is reliable for price, stock, GTIN and the "was"
 * (ticket) price, so this only adds DOM fallbacks. Delivery/collect availability
 * depends on your postcode and store, which the server doesn't have, so stock
 * comes from JSON-LD (online availability).
 */
export const jbhifi: Extractor = {
  id: 'jbhifi',
  store: 'JB Hi-Fi',
  matches: (url) => hostIs(url, 'jbhifi.com.au'),
  extract(doc, url) {
    if (!url.pathname.startsWith('/products/')) return null;
    // First PriceTag on the page is the main product's; later ones are add-ons.
    const tag = doc.querySelector('[class*="PriceTag_priceTag"]')?.closest('[class*="PriceTag_card"], [class*="PriceTag_styles"]') ?? doc;
    const actual = tag.querySelector('[class*="PriceTag_actualPriceWrapper"]');
    const header = tag.querySelector('[class*="PriceTag_priceHeader"]');
    const ticketLabel = clean(tag.querySelector('[class*="PriceTag_headerText"]')?.textContent);
    const button = clean(doc.querySelector('[data-testid="add-to-cart-button"]')?.textContent);
    return {
      isProduct: true,
      priceCents: actual ? findDollarAmount(clean(actual.textContent)) : undefined,
      wasPriceCents: /ticket|was/i.test(ticketLabel) && header ? findDollarAmount(clean(header.textContent)) : undefined,
      stock: stockFromText(button),
    };
  },
};
