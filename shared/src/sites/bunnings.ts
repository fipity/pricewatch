import { stockFromText } from '../stock.ts';
import { clean, hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { cardSearch, q } from './_search.ts';

/**
 * Bunnings. JSON-LD has price, brand and item number but no availability, and
 * stock is per store and postcode. Without a location we can only tell whether
 * the page offers "Add to Cart" (in stock online) or says it's unavailable.
 */
export const bunnings: Extractor = {
  id: 'bunnings',
  store: 'Bunnings',
  matches: (url) => hostIs(url, 'bunnings.com.au'),
  isProductUrl: (url) => /_p\d+/.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.bunnings.com.au/search/products?q=${q(s)}`,
    cards: '[data-locator^="search-product-tile-index-"]',
    price: '[data-locator="search-product-tile-price"]',
    isProductUrl: (url) => /_p\d+/.test(url.pathname),
  }),
  extract(doc, url) {
    if (!/_p\d+/.test(url.pathname)) return null;
    // Carousels ("people also bought") have their own Add to Cart buttons, so only
    // count buttons that aren't inside a card linking to a different product.
    const self = url.pathname.match(/_p(\d+)/)?.[1];
    // The first ancestor that contains product links decides: a card links to a single
    // (other) product; the main buy area's first such ancestor is a page-level block
    // that links to many products.
    const inOtherCard = (b: Element): boolean => {
      let el: Element | null = b;
      for (let i = 0; i < 12 && el; i++, el = el.parentElement) {
        const ids = new Set([...el.querySelectorAll('a[href*="_p"]')].map((a) => a.getAttribute('href')?.match(/_p(\d+)/)?.[1]).filter(Boolean));
        if (ids.size) return ids.size === 1 && !ids.has(self);
      }
      return false;
    };
    const button = [...doc.querySelectorAll('button')]
      .filter((b) => /add to cart|add to trolley|unavailable|out of stock|sold out/i.test(clean(b.textContent)) && !inOtherCard(b))
      .map((b) => clean(b.textContent))[0];
    // Bunnings Marketplace items (other sellers, online only) have a fulfilment
    // card titled "Marketplace | Online only". Bunnings' own items have no such
    // card, which can't be told apart from a redesign: not known.
    const card = doc.querySelector('[data-locator="fulfilment-info-card-title"]');
    const marketplace = card ? /^marketplace\b/i.test(clean(card.textContent)) : undefined;
    return { isProduct: true, stock: stockFromText(button), marketplace };
  },
};
