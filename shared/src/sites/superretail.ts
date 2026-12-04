import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { cardSearch, q } from './_search.ts';

/**
 * Super Retail Group stores (Salesforce Commerce Cloud): BCF, Rebel and
 * Supercheap Auto. Products are /p/<slug>/<id>.html or /p/<slug>-<id>.html and
 * JSON-LD has price, "was" price, stock and GTIN, so the site extractor only
 * names the store and gates the URL. Club/member prices are ignored: the price
 * tracked is the one everyone pays.
 */
const srg = (id: string, store: string, domain: string): Extractor => ({
  id, store,
  matches: (url) => hostIs(url, domain),
  isProductUrl: (url) => /^\/p\/.+\.html$/.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.${domain}/search?q=${q(s)}`,
    cards: '#search-result-items li.grid-tile',
    title: '.product-name',
    price: '.product-sales-price, .price-sales',
    isProductUrl: (url) => /^\/p\/.+\.html$/.test(url.pathname),
  }),
  extract: (_doc, url) => (/^\/p\/.+\.html$/.test(url.pathname) ? { isProduct: true } : null),
});

export const bcf = srg('bcf', 'BCF', 'bcf.com.au');
export const rebel = srg('rebel', 'Rebel', 'rebelsport.com.au');
export const supercheap = srg('supercheap', 'Supercheap Auto', 'supercheapauto.com.au');
