import { clean, hostIs } from '../dom.ts';
import { parsePriceCents } from '../money.ts';
import { jsonLdNodes } from '../generic/jsonld.ts';
import type { Extractor } from '../types.ts';
import { NO_GUESS, NOT_PRODUCT, priceAt, memberPairs } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

const PRODUCT = /^\/products\/[^/]+\/?$/;
type Obj = Record<string, any>;
/** Buyable online (InStoreOnly isn't). */
const BUYABLE = /schema\.org\/(InStock|LimitedAvailability|OnlineOnly)$/i;

/**
 * Kathmandu (Shopify). Each colour has its own page, /products/<slug-colour>;
 * ?variant=<id> picks a size. JSON-LD is one ProductGroup for every colour
 * and size, priced at the Regular price (members pay less: not the price
 * everyone pays). With a size in the URL that size is read; otherwise the
 * page's colour, in stock if any of its sizes can be bought online.
 * The cart drawer lists "$20 with a $50 spend" offers: nothing is guessed.
 * Search is Searchspring, which reads ?query= (not ?q=, checked live).
 */
export const kathmandu: Extractor = {
  id: 'kathmandu',
  store: 'Kathmandu',
  matches: (url) => hostIs(url, 'kathmandu.com.au'),
  isProductUrl: (url) => PRODUCT.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.kathmandu.com.au/search?query=${q(s)}`,
    gtin: true, // checked live 2026-12-06
    // Only the result grid: the page also has carousels and the cart drawer's offers.
    cards: 'x-search-grid [data-dm-surface="page"]',
    // The Regular price comes first; a Member price follows it.
    price: 'x-price p:not(.text-label)',
    isProductUrl: (url) => PRODUCT.test(url.pathname) && !url.pathname.includes('gift-card'),
  }),
  extract(doc, url) {
    if (!PRODUCT.test(url.pathname) || url.pathname.includes('gift-card')) return NOT_PRODUCT;
    // "Regular: $199.98 · Member: $139.98" (Out There Rewards): every x-price block on the page; extract() keeps the product's.
    const labelled = (b: Element, label: string) => parsePriceCents(clean([...b.querySelectorAll('p.text-label')].find((p) => clean(p.textContent) === label)?.nextElementSibling?.textContent));
    const memberOffers = memberPairs(doc.querySelectorAll('x-price'), (b) => labelled(b, 'Member:'), (b) => labelled(b, 'Regular:'));
    const base = { isProduct: true, noGuess: [...NO_GUESS], title: clean(doc.querySelector('h1')?.textContent) || undefined, memberOffers };
    const group = jsonLdNodes(doc).find((n) => n['@type'] === 'ProductGroup') as Obj | undefined;
    const variants: { v: Obj; o: Obj; u: URL | null }[] = (Array.isArray(group?.hasVariant) ? group!.hasVariant : []).map((v: Obj) => {
      const o: Obj = (Array.isArray(v.offers) ? v.offers[0] : v.offers) ?? {};
      let u: URL | null = null; try { u = new URL(o.url, url); } catch { /* no offer URL */ }
      return { v, o, u };
    });
    const variantId = url.searchParams.get('variant');
    if (variantId) {
      const one = variants.find((x) => x.u?.searchParams.get('variant') === variantId);
      if (one) return {
        ...base, title: clean(one.v.name) || base.title,
        priceCents: parsePriceCents(one.o.price), stock: BUYABLE.test(String(one.o.availability)) ? 'in_stock' : 'out_of_stock',
        gtin: one.v.gtin ?? one.v.gtin13 ?? undefined, sku: one.v.sku ? String(one.v.sku) : undefined,
      };
    }
    const path = url.pathname.replace(/\/$/, '');
    const mine = variants.filter((x) => x.u?.pathname.replace(/\/$/, '') === path);
    if (!mine.length) return { ...base, priceCents: priceAt(doc, 'x-price p:not(.text-label)') };
    const buyable = mine.filter((x) => BUYABLE.test(String(x.o.availability)));
    const prices = (buyable.length ? buyable : mine).map((x) => parsePriceCents(x.o.price)).filter((p): p is number => p !== undefined);
    return { ...base, priceCents: prices.length ? Math.min(...prices) : undefined, stock: buyable.length ? 'in_stock' : 'out_of_stock' };
  },
};
