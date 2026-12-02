import { parsePriceCents } from '../money.ts';
import { stockFromSchema } from '../stock.ts';
import { absUrl, meta } from '../dom.ts';
import type { Partial_ } from '../types.ts';

/** OpenGraph / Facebook product meta tags. */
export function fromMeta(doc: Document, url: URL): Partial_ | null {
  const price = meta(doc, 'product:price:amount') ?? meta(doc, 'og:price:amount') ?? meta(doc, 'product:sale_price:amount');
  const ogType = meta(doc, 'og:type') ?? '';
  const isProduct = /product/i.test(ogType) || price !== undefined;
  const avail = meta(doc, 'product:availability') ?? meta(doc, 'og:availability');
  const result: Partial_ = {
    title: meta(doc, 'og:title'),
    imageUrl: absUrl(meta(doc, 'og:image') ?? meta(doc, 'og:image:secure_url'), url),
    canonicalUrl: absUrl(meta(doc, 'og:url'), url),
  };
  if (!isProduct) return { ...result, isProduct: undefined } as Partial_; // still useful for title/image
  const was = meta(doc, 'product:original_price:amount');
  return {
    ...result,
    isProduct: true,
    priceCents: parsePriceCents(price),
    wasPriceCents: parsePriceCents(was),
    currency: (meta(doc, 'product:price:currency') ?? meta(doc, 'og:price:currency'))?.toUpperCase(),
    stock: stockFromSchema(avail?.replace(/\s+/g, '')) ?? stockFromSchema(avail),
    brand: meta(doc, 'product:brand'),
    gtin: meta(doc, 'product:upc') ?? meta(doc, 'product:ean'),
    sku: meta(doc, 'product:retailer_item_id'),
  };
}
