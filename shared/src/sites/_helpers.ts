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
