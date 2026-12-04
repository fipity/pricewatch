import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { priceAt } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/**
 * PLE Computers. Products are /products/<id>/<slug> (any case). JSON-LD has price,
 * stock and MPN; the page's own price (`.viPrice`) backs it up.
 * Grid cards lower down ("Was $79") belong to other products and are ignored.
 */
export const ple: Extractor = {
  id: 'ple',
  store: 'PLE',
  matches: (url) => hostIs(url, 'ple.com.au'),
  isProductUrl: (url) => /^\/products\/\d+/i.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.ple.com.au/Search/${q(s)}`,
    cards: '.itemGrid2TileStandard',
    title: '.itemGrid2TileStandardDescription a',
    price: '.itemGrid2TileStandardPrice',
    mpn: '.itemGrid2TileMfgModel',
    isProductUrl: (url) => /^\/products\/\d+/i.test(url.pathname),
  }),
  extract(doc, url) {
    if (!/^\/products\/\d+/i.test(url.pathname)) return null;
    return { isProduct: true, priceCents: priceAt(doc, '.viPrice') };
  },
};
