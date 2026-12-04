import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { priceAt } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/** Target Australia. Products are /p/<slug>/<id>. JSON-LD has price and stock. */
export const target: Extractor = {
  id: 'target',
  store: 'Target',
  matches: (url) => hostIs(url, 'target.com.au'),
  isProductUrl: (url) => url.pathname.startsWith('/p/'),
  search: cardSearch({
    url: (s) => `https://www.target.com.au/search?text=${q(s)}`,
    cards: '[data-productid][data-cnstrc-item-name]',
    title: (card) => card.getAttribute('data-cnstrc-item-name'),
    price: '[data-testid="offer-price"]',
    isProductUrl: (url) => url.pathname.startsWith('/p/'),
  }),
  extract(doc, url) {
    if (!url.pathname.startsWith('/p/')) return null;
    return { isProduct: true, priceCents: priceAt(doc, '[data-testid="price-ticket"] [data-testid="current-price"]') };
  },
};
