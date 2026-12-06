import { findDollarAmount, parsePriceCents } from '../money.ts';
import { stockFromText } from '../stock.ts';
import { clean } from '../dom.ts';
import type { Stock } from '../types.ts';

/** Price in the first element matching `sel`: "$1,299.00", "Was: $599.0" or a bare "79". */
export function priceAt(root: ParentNode | null | undefined, sel: string): number | undefined {
  const t = clean(root?.querySelector(sel)?.textContent);
  if (!t) return undefined;
  return findDollarAmount(t) ?? parsePriceCents(t);
}

/** Stock from the text of the first element matching `sel` (the main buy button). */
export const buttonStock = (doc: Document, sel: string): Stock | undefined =>
  stockFromText(clean(doc.querySelector(sel)?.textContent));

/** Not a product page: stops the generic strategies guessing (see Extractor.extract). */
export const NOT_PRODUCT = { isProduct: false } as const;

/** Structured data is the source on these stores: the heuristic reader never guesses price, was price or stock. */
export const NO_GUESS = ['priceCents', 'wasPriceCents', 'stock'] as const;

/** The nearest ancestor (or itself) that holds an element matching `sel`: a result card around its link. */
export function cardAround(el: Element, sel: string, maxUp = 8): Element | null {
  let e: Element | null = el;
  for (let i = 0; e && i < maxUp; i++, e = e.parentElement) if (e.querySelector(sel)) return e;
  return null;
}
