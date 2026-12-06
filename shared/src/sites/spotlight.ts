import { hostIs } from '../dom.ts';
import { findDollarAmount } from '../money.ts';
import type { Extractor } from '../types.ts';
import { buttonStock, NO_GUESS, NOT_PRODUCT, priceAt, memberPairs } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/** /en-au/p/<slug>/<BP code>-<colour>: each colour is its own page. (/en-nz/ is the NZ store.) */
const PRODUCT = /^\/en-au\/p\/[^/]+(?:\/[^/]+)?\/?$/;

/**
 * Spotlight: the same platform as Anaconda (same owner). Microdata has the Full
 * Price and barcode; the VIP price is members-only and ignored. Stock comes from
 * the main Add to Cart, as at Anaconda. The page's canonical link drops the
 * colour, so the listing stays on the page that was added.
 */
export const spotlight: Extractor = {
  id: 'spotlight',
  store: 'Spotlight',
  matches: (url) => hostIs(url, 'spotlightstores.com') && url.pathname.startsWith('/en-au/'),
  isProductUrl: (url) => PRODUCT.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.spotlightstores.com/en-au/search?q=${q(s)}`,
    gtin: true, // checked live 2026-12-06
    cards: '[data-component="product/productCard"]',
    link: (card) => card.getAttribute('data-product-url'),
    title: (card) => card.getAttribute('data-product-name'),
    // "Full Price: $220 | VIP $154": VIP prices aren't what everyone pays.
    price: (card) => {
      const t = card.textContent?.replace(/\s+/g, ' ') ?? '';
      return findDollarAmount(t.match(/full price:?\s*(\$[\d,.]+)/i)?.[1] ?? t);
    },
    isProductUrl: (url) => PRODUCT.test(url.pathname) && !url.pathname.includes('egift'),
  }),
  extract(doc, url) {
    if (!PRODUCT.test(url.pathname) || url.pathname.includes('egift')) return NOT_PRODUCT;
    return {
      isProduct: true, noGuess: [...NO_GUESS],
      priceCents: priceAt(doc, '.price.price-standard'), stock: buttonStock(doc, '#addToCart'),
      canonicalUrl: `${url.origin}${url.pathname}`,
      // VIP beside the full price.
      memberOffers: memberPairs([...doc.querySelectorAll('.price.price-vip')].map((e) => e.parentElement!), (b) => priceAt(b, '.price.price-vip .amount'), (b) => priceAt(b, '.price.price-standard .amount')),
    };
  },
};
