import { findDollarAmount } from '../money.ts';
import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { buttonStock, priceAt, memberPairs } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/**
 * Anaconda. Products are /en-au/p/<slug>[/<sku>]. Microdata has the full price
 * and GTIN; the CLUB price is members-only and ignored. No availability in the
 * markup, so stock comes from the main "Add to Cart".
 */
export const anaconda: Extractor = {
  id: 'anaconda',
  store: 'Anaconda',
  matches: (url) => hostIs(url, 'anacondastores.com'),
  isProductUrl: (url) => /^\/(en-au\/)?p\//.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.anacondastores.com/en-au/search?text=${q(s)}`,
    cards: '[data-component="product/productCard"]',
    link: (card) => card.getAttribute('data-product-url'),
    title: (card) => card.getAttribute('data-product-name'),
    // Cards show "FULL PRICE $159.99 | CLUB $79": members' prices aren't what everyone pays.
    price: (card) => {
      const t = card.textContent?.replace(/\s+/g, ' ') ?? '';
      const full = t.match(/full price:?\s*(\$[\d,.]+)/i)?.[1];
      return findDollarAmount(full ?? t);
    },
    isProductUrl: (url) => /^\/(en-au\/)?p\//.test(url.pathname),
  }),
  extract(doc, url) {
    if (!/^\/(en-au\/)?p\//.test(url.pathname)) return null;
    return { isProduct: true, priceCents: priceAt(doc, '.price.price-standard'), stock: buttonStock(doc, '#addToCart'),
      // CLUB (Adventure Club members) beside the full price.
      memberOffers: memberPairs([...doc.querySelectorAll('.price.price-vip')].map((e) => e.parentElement!), (b) => priceAt(b, '.price.price-vip .amount'), (b) => priceAt(b, '.price.price-standard .amount')), };
  },
};
