import { parsePriceCents } from '../money.ts';
import { stockFromSchema } from '../stock.ts';
import { absUrl, clean } from '../dom.ts';
import type { Partial_ } from '../types.ts';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = <T>(v: T | T[] | undefined | null): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const types = (o: Obj): string[] => arr(o['@type'] as string | string[]).map((t) => String(t).replace(/^.*[/#]/, ''));
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined);

/** Every JSON-LD node on the page, with @graph and nested arrays flattened. */
export function jsonLdNodes(doc: Document): Obj[] {
  const out: Obj[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 4) return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if (!isObj(v)) return;
    out.push(v);
    if (v['@graph']) walk(v['@graph'], depth + 1);
    if (v.mainEntity) walk(v.mainEntity, depth + 1);
  };
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try { walk(JSON.parse(s.textContent ?? ''), 0); } catch { /* malformed JSON-LD is common; skip it */ }
  }
  return out;
}

function pickProduct(nodes: Obj[]): Obj | undefined {
  const products = nodes.filter((n) => types(n).some((t) => t === 'Product' || t === 'ProductGroup' || t === 'IndividualProduct'));
  // Prefer one that has offers.
  return products.find((p) => p.offers || p.hasVariant) ?? products[0];
}

function offersOf(p: Obj): Obj[] {
  const offers = arr(p.offers as Obj | Obj[]).filter(isObj);
  if (!offers.length && p.hasVariant) {
    // ProductGroup: use the first variant with offers.
    for (const v of arr(p.hasVariant as Obj[]).filter(isObj)) {
      const o = arr(v.offers as Obj | Obj[]).filter(isObj);
      if (o.length) return o;
    }
  }
  // AggregateOffer may wrap a list of offers.
  return offers.flatMap((o) => (types(o).includes('AggregateOffer') && o.offers ? [o, ...arr(o.offers as Obj[]).filter(isObj)] : [o]));
}

function offerPrice(o: Obj): number | undefined {
  const direct = parsePriceCents(o.price ?? o.lowPrice);
  if (direct !== undefined) return direct;
  for (const spec of arr(o.priceSpecification as Obj | Obj[]).filter(isObj)) {
    const pt = str(spec.priceType) ?? '';
    if (/Strikethrough|ListPrice|SRP|MSRP/i.test(pt)) continue;
    const c = parsePriceCents(spec.price);
    if (c !== undefined) return c;
  }
  return undefined;
}

function offerWasPrice(o: Obj): number | undefined {
  for (const spec of arr(o.priceSpecification as Obj | Obj[]).filter(isObj)) {
    if (/Strikethrough|ListPrice|SRP|MSRP/i.test(str(spec.priceType) ?? '')) return parsePriceCents(spec.price);
  }
  return undefined;
}

function imageOf(v: unknown, base: URL): string | undefined {
  for (const i of arr(v as unknown[])) {
    const u = typeof i === 'string' ? i : isObj(i) ? str(i.url) ?? str(i.contentUrl) : undefined;
    if (u) return absUrl(u, base);
  }
  return undefined;
}

export function fromJsonLd(doc: Document, url: URL): Partial_ | null {
  const p = pickProduct(jsonLdNodes(doc));
  if (!p) return null;
  const offers = offersOf(p);
  // Prefer an AUD offer with a price, then any offer with a price.
  const priced = offers.filter((o) => offerPrice(o) !== undefined);
  const offer = priced.find((o) => /^AUD$/i.test(str(o.priceCurrency) ?? '')) ?? priced[0] ?? offers[0];
  const brand = isObj(p.brand) ? str(p.brand.name) : str(p.brand);
  const gtin = str(p.gtin13) ?? str(p.gtin) ?? str(p.gtin12) ?? str(p.gtin14) ?? str(p.gtin8) ?? (offer && (str(offer.gtin13) ?? str(offer.gtin)));
  return {
    isProduct: true,
    title: str(p.name) ? clean(str(p.name)) : undefined,
    priceCents: offer ? offerPrice(offer) : undefined,
    wasPriceCents: offer ? offerWasPrice(offer) : undefined,
    currency: offer ? str(offer.priceCurrency)?.toUpperCase() : undefined,
    stock: offer ? stockFromSchema(str(offer.availability)) : undefined,
    imageUrl: imageOf(p.image, url),
    canonicalUrl: absUrl(str(p.url) ?? (offer && str(offer.url)), url),
    gtin: gtin?.replace(/\D/g, '') || undefined,
    mpn: str(p.mpn),
    brand,
    sku: str(p.sku),
  };
}
