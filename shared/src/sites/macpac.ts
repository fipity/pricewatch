import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { NO_GUESS, NOT_PRODUCT, priceAt, memberPairs } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

const PRODUCT = /^\/[^/]+\/\d{6}\.html$/;

/**
 * Macpac (Salesforce Commerce). Products are /<slug>/<6 digits>.html; the page's
 * microdata has the price everyone pays and the stock (it agreed with the
 * Add to bag button, 2026-12-06). Members pay less: a card's "Members" price
 * is a club price, so the standard price is the one read.
 */
export const macpac: Extractor = {
  id: 'macpac',
  store: 'Macpac',
  matches: (url) => hostIs(url, 'macpac.com.au'),
  isProductUrl: (url) => PRODUCT.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.macpac.com.au/search/go?q=${q(s)}&lang=en_AU`,
    cards: '#search-result-items .product-tile',
    // Colour choices ride on the link's query: the listing is the product page.
    link: (card, page) => {
      const href = card.querySelector('a.thumb-link[href], a[href*=".html"]')?.getAttribute('href');
      if (!href) return null;
      const u = new URL(href, page); u.search = ''; return u.href;
    },
    // "A$299.99 | Members A$239.99": a club price leaves the standard one as the price; otherwise the sale price is it.
    price: (card) => card.querySelector('.price-sales.club-price') ? priceAt(card, '.price-standard') : priceAt(card, '.price-sales') ?? priceAt(card, '.price-standard'),
    isProductUrl: (url) => PRODUCT.test(url.pathname),
  }),
  extract(doc, url) {
    if (!PRODUCT.test(url.pathname)) return NOT_PRODUCT;
    return {
      isProduct: true, noGuess: [...NO_GUESS],
      // "A$299.99 | Members A$239.99"
      memberOffers: memberPairs(doc.querySelectorAll('.product-price'), (b) => priceAt(b, '.price-sales.club-price .price-value'), (b) => priceAt(b, '.price-standard.has-club-price')),
    };
  },
};
