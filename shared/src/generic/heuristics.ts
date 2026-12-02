import { findDollarAmount } from '../money.ts';
import { stockFromText } from '../stock.ts';
import { attr, clean, text } from '../dom.ts';
import type { Partial_ } from '../types.ts';

const PRICE_SEL = '[itemprop="price"], [class*="price" i], [id*="price" i], [data-testid*="price" i]';
// Labels that mean "not the price you pay now".
const NOT_NOW = /\b(was|old|strike|before|compare|rrp|list|regular|original|save|saving|discount|unit|per|each|from|instal|afterpay|zip|month|week|shipping|delivery)\b/i;
const WAS = /\b(was|old|strike|compare|rrp|list|original|regular)/i;

const isStruck = (el: Element): boolean => !!el.closest('del, s, strike');
const label = (el: Element): string =>
  [el.getAttribute('class'), el.id, el.getAttribute('data-testid'), el.getAttribute('aria-label')].filter(Boolean).join(' ');

/** Whether `a` comes after `b` in document order. */
const after = (a: Node, b: Node) => !!(b.compareDocumentPosition(a) & 4);

/**
 * Last-resort guesses from page structure. Picks the first price-like element
 * after the page's <h1>, skipping was/save/per-unit prices. Never as reliable
 * as structured data, so it only fills fields that nothing else found.
 */
export function fromHeuristics(doc: Document, _url: URL): Partial_ {
  const h1 = doc.querySelector('main h1, [role="main"] h1, h1');
  const title = h1 ? clean(h1.textContent) : undefined;

  let priceCents: number | undefined;
  let wasPriceCents: number | undefined;
  const candidates = [...doc.querySelectorAll(PRICE_SEL)].filter((el) => {
    const t = clean(el.textContent);
    return t.length > 0 && t.length <= 40 && !el.closest('nav, header, footer, [role="navigation"]') &&
      // Skip wrappers: they hold several prices (was + now + instalments). Use the leaves.
      (t.match(/\$/g) ?? []).length <= 1 && !el.querySelector(PRICE_SEL + ', del, s, strike');
  });
  const ordered = h1 ? [...candidates.filter((c) => after(c, h1)), ...candidates.filter((c) => !after(c, h1))] : candidates;
  for (const el of ordered) {
    const amount = findDollarAmount(clean(el.textContent)) ?? (el.getAttribute('content') ? findDollarAmount('$' + el.getAttribute('content')) : undefined);
    if (amount === undefined || amount === 0) continue;
    const lbl = label(el) + ' ' + label(el.parentElement ?? el);
    if (isStruck(el) || WAS.test(lbl)) { wasPriceCents ??= amount; continue; }
    if (NOT_NOW.test(lbl) || NOT_NOW.test(clean(el.textContent).replace(/\$[\d.,\s]+/g, ''))) continue;
    if (priceCents === undefined) { priceCents = amount; break; }
  }
  if (wasPriceCents !== undefined && priceCents !== undefined && wasPriceCents <= priceCents) wasPriceCents = undefined;

  // Stock: look at availability-ish labels first, then the main buy button.
  const stockText =
    text(doc, '[class*="availability" i], [id*="availability" i], [class*="stock" i], [data-testid*="stock" i]') ?? '';
  const button = [...doc.querySelectorAll('button, input[type="submit"]')]
    .map((b) => clean(b.textContent) || b.getAttribute('value') || '')
    .find((t) => /add to (cart|trolley|bag|basket)|buy now|sold out|out of stock/i.test(t));
  const stock = stockFromText(stockText) ?? stockFromText(button);

  return {
    title,
    priceCents,
    wasPriceCents,
    stock,
    imageUrl: attr(doc, 'main img[src], img[src]', 'src'),
  };
}
