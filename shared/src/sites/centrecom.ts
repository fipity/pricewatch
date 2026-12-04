import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { priceAt } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/**
 * Centre Com. Product URLs are bare slugs (like category URLs), so a page counts
 * as a product when it has the product price block. JSON-LD has price, stock and
 * GTIN (stock
 * stays with JSON-LD); the strike-through "Don't Pay $349" RRP is only in the page.
 */
export const centreCom: Extractor = {
  id: 'centrecom',
  store: 'Centre Com',
  matches: (url) => hostIs(url, 'centrecom.com.au'),
  isProductUrl: (url) => /^\/[a-z0-9]+(-[a-z0-9]+)+\/?$/.test(url.pathname),
  search: cardSearch({
    // Search results are drawn by the page's own script from ?q=.
    url: (s) => `https://www.centrecom.com.au/?q=${q(s)}`,
    cards: '.productGridContainer .prbox_box',
    title: '.prbox_name',
    price: '.saleprice',
    isProductUrl: (url) => /^\/[a-z0-9]+(-[a-z0-9]+)+\/?$/.test(url.pathname),
  }),
  extract(doc) {
    const prices = doc.querySelector('.prod_price_current')?.closest('.prices');
    if (!prices) return null;
    return {
      isProduct: true,
      priceCents: priceAt(prices, '.prod_price_current'),
      wasPriceCents: priceAt(prices, '.prod_price_rrp'),
    };
  },
};
