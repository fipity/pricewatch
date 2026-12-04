import { findDollarAmount } from '../money.ts';
import { stockFromText } from '../stock.ts';
import { clean, hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { cardSearch, q } from './_search.ts';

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
  isProductUrl: (url) => url.pathname.startsWith('/products/'),
  search: cardSearch({
    gtin: true, // a barcode search finds the product (checked 2026-12-04)
    url: (s) => `https://www.jbhifi.com.au/search?query=${q(s)}`,
    cards: '[data-search-results-content] .ProductCard',
    title: '[data-testid="product-card-title"]',
    price: '[class*="PriceTag_actualPriceWrapper"]',
    isProductUrl: (url) => url.pathname.startsWith('/products/'),
  }),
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
