import { clean, hostIs } from '../dom.ts';
import { parsePriceCents } from '../money.ts';
import { stockFromSchema } from '../stock.ts';
import { jsonLdNodes } from '../generic/jsonld.ts';
import type { Extractor } from '../types.ts';
import { NO_GUESS, NOT_PRODUCT, priceAt, memberPairs } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/** /p/<slug> or /p/<slug>/<size sku>. */
const PRODUCT = /^\/p\/[^/]+(?:\/(\d+))?\/?$/;
type Obj = Record<string, any>;

/**
 * Petbarn. Each size of a product has its own page (/p/<slug>/<sku>) and
 * barcode; /p/<slug> shows a default size. JSON-LD is a ProductGroup with one
 * variant per size, priced at the price everyone pays (not the Friends for
 * Life member price). This takes the size in the URL, else the one the page
 * has selected, and pins the listing to that size's own page and name.
 */
export const petbarn: Extractor = {
  id: 'petbarn',
  store: 'Petbarn',
  matches: (url) => hostIs(url, 'petbarn.com.au'),
  isProductUrl: (url) => PRODUCT.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.petbarn.com.au/catalogsearch/result/q/${q(s)}`,
    gtin: true, // checked live 2026-12-06
    cards: (doc) => [...doc.querySelectorAll('[data-identifier-id="product-tile-global"]')].filter((t) => !/\bSponsored\b/.test(t.textContent ?? '')),
    title: (card) => [card.querySelector('[data-identifier-id="brand"]')?.textContent, card.querySelector('[data-identifier-id="product-name"]')?.textContent].map((s) => clean(s)).filter(Boolean).join(' '),
    // Non-member price; tiles without a member price show one price.
    price: (card) => priceAt(card, '[data-identifier-id="regular-price-line"]') ?? priceAt(card, '[data-identifier-id="price-container"]'),
    isProductUrl: (url) => PRODUCT.test(url.pathname),
  }),
  extract(doc, url) {
    const m = url.pathname.match(PRODUCT);
    if (!m) return NOT_PRODUCT;
    const group = jsonLdNodes(doc).find((n) => n['@type'] === 'ProductGroup') as Obj | undefined;
    const variants: Obj[] = Array.isArray(group?.hasVariant) ? group!.hasVariant : [];
    if (!variants.length) return { isProduct: true, noGuess: [...NO_GUESS] };
    const selected = doc.querySelector('a[aria-current="true"][href*="/p/"]')?.getAttribute('href')?.match(/\/(\d+)\/?$/)?.[1];
    const sku = m[1] ?? selected;
    const v = variants.find((x) => String(x.sku) === sku) ?? (variants.length === 1 ? variants[0] : undefined);
    if (!v) return { isProduct: true, noGuess: [...NO_GUESS] };
    const offer: Obj = Array.isArray(v.offers) ? v.offers[0] : v.offers ?? {};
    return {
      isProduct: true, noGuess: [...NO_GUESS],
      title: clean(v.name) || undefined,
      priceCents: parsePriceCents(offer.price),
      stock: stockFromSchema(offer.availability),
      gtin: v.gtin13 ?? v.gtin ?? undefined,
      sku: String(v.sku),
      canonicalUrl: offer.url || undefined,
      // "Member Price $84.00 · Non-Member: $88.99" (Friends for Life)
      memberOffers: memberPairs(doc.querySelectorAll('[class*="ProductPrice_priceBlock"]'), (b) => priceAt(b, '[class*="ProductPrice_memberPrice"]'), (b) => priceAt(b, '[class*="ProductPrice_nonMemberPrice"]')),
    };
  },
};
