import { clean, hostIs } from '../dom.ts';
import { findDollarAmount } from '../money.ts';
import type { Extractor } from '../types.ts';
import { NO_GUESS, NOT_PRODUCT } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/** /product/<slug>-<id> (or /product/<id>). */
const PRODUCT = /^\/product\/(?:[a-z0-9-]+-)?\d{6,}\/?$/;
/** The price block's screen-reader sentence: "Price is now $169.15, it was $199.00". */
const SAYS = /^Price is now (\$[\d,.]+), it was (\$[\d,.]+)/i;

/**
 * David Jones. JSON-LD has the price and stock (it agreed with Add to Bag on
 * 6 pages, 2026-12-06); the was price comes from the sentence the page reads
 * out to screen readers. Class names are build hashes, so nothing relies on
 * them. Names often start with the model number ("BKE735BSS Soft Top…").
 */
export const davidJones: Extractor = {
  id: 'davidjones',
  store: 'David Jones',
  matches: (url) => hostIs(url, 'davidjones.com'),
  isProductUrl: (url) => PRODUCT.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.davidjones.com/search?q=${q(s)}`,
    cards: 'li > article',
    title: (card) => [card.querySelector('p')?.textContent, card.querySelector('h2')?.textContent].map((s) => clean(s)).filter(Boolean).join(' '),
    // The first price shown is the one you pay (a sale price, or the only one).
    price: (card) => findDollarAmount(clean(card.querySelector('[aria-hidden="true"] > span')?.textContent)),
    isProductUrl: (url) => PRODUCT.test(url.pathname),
  }),
  extract(doc, url) {
    if (!PRODUCT.test(url.pathname)) return NOT_PRODUCT;
    const says = [...doc.querySelectorAll('span')].map((s) => clean(s.textContent)).find((t) => SAYS.test(t))?.match(SAYS);
    const h1 = clean(doc.querySelector('h1')?.textContent);
    const model = h1.match(/^([A-Z]{1,6}\d[A-Z0-9-]{3,})\s/)?.[1];
    return { isProduct: true, noGuess: [...NO_GUESS], wasPriceCents: says?.[2] ? findDollarAmount(says[2]) : undefined, mpn: model };
  },
};
