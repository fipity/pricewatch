import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { NO_GUESS, NOT_PRODUCT, priceAt } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

const PRODUCT = /^\/products\/[^/]+\/?$/;

/**
 * Ted's Cameras (Shopify). JSON-LD has the price, stock and barcode; its "mpn"
 * is Ted's own item number (122213 for a Sony A7 IV), so it is dropped rather
 * than compared with real model numbers. A sale strikes through the old price.
 * Search results come from Nosto after the page loads: only its result grid
 * counts (the page also has a recommendations carousel and a hidden native grid).
 */
export const teds: Extractor = {
  id: 'teds',
  store: "Ted's Cameras",
  matches: (url) => hostIs(url, 'teds.com.au'),
  isProductUrl: (url) => PRODUCT.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.teds.com.au/search?q=${q(s)}`,
    gtin: true, // checked live 2026-12-06
    cards: (doc) => [...doc.querySelectorAll('main.nosto-serp-content product-card')].filter((c) => !c.closest('#search-results-placement, .nosto-swiper, .nosto-serp-content-native')),
    title: '.product-card-title',
    price: 'product-price .price',
    isProductUrl: (url) => PRODUCT.test(url.pathname),
  }),
  extract(doc, url) {
    if (!PRODUCT.test(url.pathname)) return NOT_PRODUCT;
    return { isProduct: true, noGuess: [...NO_GUESS], settled: ['mpn'], wasPriceCents: priceAt(doc, 'product-price .compare-at-price') };
  },
};
