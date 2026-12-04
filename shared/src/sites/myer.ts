import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { cardSearch, q } from './_search.ts';

/**
 * Myer. Products are /p/<slug>. JSON-LD has one offer: the default variant
 * (e.g. the largest size), while the page shows the range ("$135 - $265"), so
 * the price is the default variant's.
 */
export const myer: Extractor = {
  id: 'myer',
  store: 'Myer',
  matches: (url) => hostIs(url, 'myer.com.au'),
  isProductUrl: (url) => url.pathname.startsWith('/p/'),
  search: cardSearch({
    url: (s) => `https://www.myer.com.au/search?query=${q(s)}`,
    cards: 'li[data-automation="product-grid-item"]',
    // Brand and name are separate elements ("Breville" + "The Soft Top Luxe Kettle").
    title: (card) => {
      const brand = card.querySelector('[data-automation="product-brand"]')?.textContent?.trim();
      const name = card.querySelector('[data-cnstrc-item-name]')?.getAttribute('data-cnstrc-item-name')?.trim();
      return name ? [brand, name].filter(Boolean).join(' ') : null;
    },
    price: '[data-automation="product-price-now"]',
    isProductUrl: (url) => url.pathname.startsWith('/p/'),
  }),
  extract: (_doc, url) => (url.pathname.startsWith('/p/') ? { isProduct: true } : null),
};
