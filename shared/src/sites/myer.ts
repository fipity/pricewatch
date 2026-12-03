import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';

/**
 * Myer. Products are /p/<slug>. JSON-LD has one offer: the default variant
 * (e.g. the largest size), while the page shows the range ("$135 - $265"), so
 * the price is the default variant's.
 */
export const myer: Extractor = {
  id: 'myer',
  store: 'Myer',
  matches: (url) => hostIs(url, 'myer.com.au'),
  extract: (_doc, url) => (url.pathname.startsWith('/p/') ? { isProduct: true } : null),
};
