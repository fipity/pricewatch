import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { NO_GUESS, NOT_PRODUCT, priceAt } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/** /product/<slug>-<id> */
const PRODUCT = /^\/product\/[a-z0-9-]+-\d+\/?$/;

/**
 * MSY. JSON-LD has the price, stock and model number; a sale shows
 * "Was: $799.0 | Save $30.0". The "Customise your PC" build service is not a product.
 */
export const msy: Extractor = {
  id: 'msy',
  store: 'MSY',
  matches: (url) => hostIs(url, 'msy.com.au'),
  isProductUrl: (url) => PRODUCT.test(url.pathname) && !url.pathname.includes('customise-your-pc'),
  search: cardSearch({
    url: (s) => `https://www.msy.com.au/search.php?cat_id=&keywords=${q(s)}`,
    cards: 'li.search_goods_list',
    price: '.goods_price',
    // "Samsung 990 Pro 2TB … (MZ-V9P2T0BW)"
    mpn: (card) => card.querySelector('.goods_name a')?.getAttribute('title')?.match(/\(([A-Z0-9][A-Z0-9-]{3,})\)\s*$/)?.[1],
    isProductUrl: (url) => PRODUCT.test(url.pathname) && !url.pathname.includes('customise-your-pc'),
  }),
  extract(doc, url) {
    if (!PRODUCT.test(url.pathname) || url.pathname.includes('customise-your-pc')) return NOT_PRODUCT;
    return { isProduct: true, noGuess: [...NO_GUESS], wasPriceCents: priceAt(doc, '.market-price del') };
  },
};
