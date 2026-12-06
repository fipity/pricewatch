import { fromJsonLd } from './generic/jsonld.ts';
import { fromMicrodata } from './generic/microdata.ts';
import { fromMeta } from './generic/meta.ts';
import { fromHeuristics } from './generic/heuristics.ts';
import { absUrl, attr, stripUrl } from './dom.ts';
import { extractorFor, storeNameFor } from './registry.ts';
import type { ExtractResult, Field, Partial_, ProductData } from './types.ts';

export const VERSION = '2';

const FIELDS: Field[] = ['title', 'priceCents', 'wasPriceCents', 'currency', 'stock', 'imageUrl', 'canonicalUrl', 'gtin', 'mpn', 'brand', 'sku', 'marketplace', 'seller', 'shipsFrom', 'availability', 'storeStock'];

/**
 * Read a product from a page. Order: the site extractor for the URL (if any),
 * then JSON-LD, microdata, OpenGraph/product meta tags, then heuristics.
 * Each later strategy only fills fields the earlier ones left empty.
 */
export function extract(doc: Document, href: string): ExtractResult {
  const url = new URL(href);
  const site = extractorFor(url);
  const strategies: [string, () => Partial_ | null][] = [
    ['site', () => (site ? site.extract(doc, url) : null)],
    ['jsonld', () => fromJsonLd(doc, url)],
    ['microdata', () => fromMicrodata(doc, url)],
    ['meta', () => fromMeta(doc, url)],
    ['heuristic', () => fromHeuristics(doc, url)],
  ];

  const product: ProductData = { stock: 'unknown' };
  const sources: ExtractResult['sources'] = {};
  let isProduct = false;
  const settled = new Set<Field>();
  const noGuess = new Set<Field>();
  let memberOffers: { memberCents: number; regularCents: number }[] = [];
  for (const [name, run] of strategies) {
    let part: Partial_ | null = null;
    try { part = run(); } catch (e) { console.warn(`[pricewatch] ${name} extractor failed`, e); }
    if (!part) continue;
    if (name === 'site') { for (const f of part.settled ?? []) settled.add(f); for (const f of part.noGuess ?? []) noGuess.add(f); memberOffers = part.memberOffers ?? []; }
    if (name === 'site' && part.isProduct === false) {
      return { ok: false, error: 'not_product', extractor: site!.id, store: site!.store, product, sources, version: VERSION };
    }
    if (part.isProduct) isProduct = true;
    for (const f of FIELDS) {
      if (name !== 'site' && settled.has(f)) continue;
      if (name === 'heuristic' && noGuess.has(f)) continue;
      const v = part[f];
      if (v === undefined || v === null || v === '') continue;
      if (f === 'stock' ? product.stock !== 'unknown' : product[f] !== undefined) continue;
      // A site extractor knows where the real buy button is; heuristics would grab
      // any "Add to cart" on the page (carousels), so they don't decide stock there.
      if (f === 'stock' && name === 'heuristic' && site) continue;
      (product as unknown as Record<string, unknown>)[f] = v;
      sources[f] = name;
    }
  }

  // A member price only beside the regular price that was read, and below it.
  const member = memberOffers.find((o) => o.regularCents === product.priceCents && o.memberCents < o.regularCents);
  if (member) { product.memberPriceCents = member.memberCents; sources.memberPriceCents = 'site'; }
  // A "was" price must be higher than the current price to mean anything.
  if (product.wasPriceCents !== undefined && (product.priceCents === undefined || product.wasPriceCents <= product.priceCents)) {
    delete product.wasPriceCents;
    delete sources.wasPriceCents;
  }
  product.currency ??= 'AUD';
  product.imageUrl = absUrl(product.imageUrl, url);
  // Some stores (Costco) give an http:// og:image on an https page; https pages show it fine over https.
  if (url.protocol === 'https:' && product.imageUrl?.startsWith('http://')) product.imageUrl = 'https://' + product.imageUrl.slice(7);
  // A site extractor's canonical URL wins (Petbarn: the size's own page, where <link rel=canonical> drops the size).
  product.canonicalUrl = (sources.canonicalUrl === 'site' ? absUrl(product.canonicalUrl, url) : undefined)
    ?? absUrl(attr(doc, 'link[rel="canonical"]', 'href'), url) ?? product.canonicalUrl ?? stripUrl(url.href);
  if (!product.imageUrl) delete product.imageUrl;

  // Only trust a heuristic-only price when the page also looks like a product page.
  if (!isProduct && sources.priceCents === 'heuristic' && product.stock === 'unknown') {
    delete product.priceCents;
    delete sources.priceCents;
  }
  if (sources.priceCents === 'heuristic' || sources.stock === 'heuristic') isProduct ||= product.priceCents !== undefined;

  const base = { extractor: site?.id ?? 'generic', store: site?.store ?? storeNameFor(url), product, sources, version: VERSION };
  if (!isProduct) return { ...base, ok: false, error: 'not_product' };
  if (product.priceCents === undefined) return { ...base, ok: false, error: 'price_not_found' };
  return { ...base, ok: true };
}
