import type { Stock } from './types.ts';

/** schema.org ItemAvailability (URL or bare name) → Stock. */
export function stockFromSchema(value: unknown): Stock | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  const v = value.replace(/^https?:\/\/schema\.org\//i, '').trim().toLowerCase();
  if (['instock', 'limitedavailability', 'onlineonly', 'instoreonly', 'in stock', 'in_stock'].includes(v)) return 'in_stock';
  if (['outofstock', 'soldout', 'discontinued', 'out of stock', 'out_of_stock', 'oos'].includes(v)) return 'out_of_stock';
  return undefined; // PreOrder, BackOrder, PreSale, MadeToOrder… → let other sources decide
}

const OUT = /\b(out of stock|sold out|currently unavailable|no longer available|unavailable online|not available (for delivery|online))\b/i;
const IN = /\b(in stock|add to (cart|trolley|bag|basket)|buy now)\b/i;

/** Stock from a short piece of visible text, e.g. an availability label or a button. */
export function stockFromText(text: string | null | undefined): Stock | undefined {
  if (!text) return undefined;
  if (OUT.test(text)) return 'out_of_stock';
  if (IN.test(text)) return 'in_stock';
  return undefined;
}

/** A store's own stock line ("In Stock", "Low stock", "Unavailable", "Out of Stock"). */
export function storeStockFromText(text: string | null | undefined): Stock | undefined {
  const t = (text ?? '').trim();
  if (!t) return undefined;
  if (/\b(unavailable|out of stock|no stock|sold out|not (in stock|available))\b/i.test(t)) return 'out_of_stock';
  if (/\b(in stock|low stock|available)\b/i.test(t)) return 'in_stock';
  return undefined;
}

