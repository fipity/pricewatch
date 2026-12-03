import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { priceAt } from './_helpers.ts';

/** Target Australia. Products are /p/<slug>/<id>. JSON-LD has price and stock. */
export const target: Extractor = {
  id: 'target',
  store: 'Target',
  matches: (url) => hostIs(url, 'target.com.au'),
  extract(doc, url) {
    if (!url.pathname.startsWith('/p/')) return null;
    return { isProduct: true, priceCents: priceAt(doc, '[data-testid="price-ticket"] [data-testid="current-price"]') };
  },
};
