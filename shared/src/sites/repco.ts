import { clean, hostIs } from '../dom.ts';
import { parsePriceCents } from '../money.ts';
import type { Extractor, StoreStock } from '../types.ts';
import { storeStockFromText } from '../stock.ts';
import { NO_GUESS, NOT_PRODUCT } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/** /<categories>/<slug>/p/<code>; /p/<code> alone opens the same page (normaliseUrl keeps that). */
const PRODUCT = /\/p\/[A-Za-z0-9]+\/?$/;

/** With a store chosen: "<store> · In Stock · Change Store", and the in-store collect line. */
function yourStore(doc: Document): StoreStock | undefined {
  const stock = storeStockFromText(clean(doc.querySelector('.product-eligibility .stock-status')?.textContent));
  if (!stock) return undefined;
  const note = clean(doc.querySelector('#instore-tab .stock-message li')?.textContent).replace(/\*$/, '');
  return { stock, ...(note && { note }) };
}

/**
 * Repco. JSON-LD has the price and barcode. Stock depends on a chosen store:
 * without one, every page's JSON-LD says InStock while every search card says
 * outOfStock and there's no buy button (16 pages, 2026-12-06), so stock is
 * left unknown rather than guessed. With a home store set (Round 6) the page
 * shows stock at that store: `storeStock`. The model number ends the title.
 */
export const repco: Extractor = {
  id: 'repco',
  store: 'Repco',
  matches: (url) => hostIs(url, 'repco.com.au'),
  isProductUrl: (url) => PRODUCT.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.repco.com.au/search?text=${q(s)}`,
    cards: '.product-tile[data-sku]',
    price: (card) => parsePriceCents(card.getAttribute('data-price')),
    // "Penrite HPR 5 … 5L - HPR05005"
    mpn: (card) => clean(card.querySelector('a[title]')?.getAttribute('title')).match(/ - ([A-Z0-9][A-Z0-9-]{3,})$/)?.[1],
    isProductUrl: (url) => PRODUCT.test(url.pathname),
  }),
  extract(doc, url) {
    if (!PRODUCT.test(url.pathname)) return NOT_PRODUCT;
    const mpn = clean(doc.querySelector('h1')?.textContent).match(/ - ([A-Z0-9][A-Z0-9-]{3,})$/)?.[1];
    return { isProduct: true, noGuess: [...NO_GUESS], stock: 'unknown', settled: ['stock'], mpn, storeStock: yourStore(doc) };
  },
};
