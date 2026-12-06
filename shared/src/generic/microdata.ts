import { parsePriceCents } from '../money.ts';
import { stockFromSchema } from '../stock.ts';
import { absUrl, clean } from '../dom.ts';
import type { Partial_ } from '../types.ts';

/** Value of an itemprop element per the microdata spec (content/href/src/text). */
function propValue(el: Element | null): string | undefined {
  if (!el) return undefined;
  const v = el.getAttribute('content') ?? el.getAttribute('href') ?? el.getAttribute('src') ?? el.getAttribute('value') ?? el.textContent;
  const c = clean(v);
  return c || undefined;
}

/**
 * A scope's own property: the first `itemprop` whose nearest enclosing item is
 * this scope, not one nested in it. A Product scope often wraps the whole page,
 * breadcrumbs included, and a breadcrumb's "Home" is not the product's name.
 */
function own(scope: Element, name: string): Element | null {
  for (const el of scope.querySelectorAll(`[itemprop~="${name}"]`)) {
    if (el.parentElement?.closest('[itemscope]') === scope) return el;
  }
  return null;
}

export function fromMicrodata(doc: Document, url: URL): Partial_ | null {
  const scope = doc.querySelector('[itemtype*="schema.org/Product"]');
  if (!scope) return null;
  const prop = (name: string) => own(scope, name) ?? scope.querySelector(`[itemprop="${name}"]`);
  const offer = own(scope, 'offers') ?? scope.querySelector('[itemprop="offers"]') ?? scope;
  const op = (name: string) => (offer === scope ? null : own(offer, name) ?? offer.querySelector(`[itemprop="${name}"]`)) ?? prop(name);
  const gtin = ['gtin13', 'gtin', 'gtin12', 'gtin14', 'gtin8'].map((g) => propValue(prop(g))).find(Boolean);
  return {
    isProduct: true,
    title: propValue(prop('name')),
    priceCents: parsePriceCents(propValue(op('price')) ?? propValue(op('lowPrice'))),
    currency: propValue(op('priceCurrency'))?.toUpperCase(),
    stock: stockFromSchema(propValue(op('availability'))),
    imageUrl: absUrl(propValue(prop('image')), url),
    gtin: gtin?.replace(/\D/g, '') || undefined,
    mpn: propValue(prop('mpn')),
    brand: propValue(scope.querySelector('[itemprop="brand"] [itemprop="name"]')) ?? propValue(prop('brand')),
    sku: propValue(prop('sku')),
  };
}
