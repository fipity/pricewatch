import { stockFromText } from '../stock.ts';
import { clean, hostIs } from '../dom.ts';
import type { Extractor, StoreStock } from '../types.ts';
import { storeStockFromText } from '../stock.ts';
import { cardSearch, q } from './_search.ts';

/**
 * The chosen store's lines under its name: "Find in-store: Unavailable",
 * "Delivered to store: Est Tue 8 Dec" (or "Collect within 2 hours"). Stock is the
 * in-store line; the collect line is the note.
 */
function yourStore(doc: Document): StoreStock | undefined {
  const wrap = doc.querySelector('[data-ref="store-name"]')?.closest('[class*="AvailabilityWrapper"]');
  if (!wrap) return undefined;
  const lines = [...wrap.querySelectorAll('p')].map((p) => clean(p.textContent)).filter(Boolean);
  const after = (re: RegExp) => { const i = lines.findIndex((l) => re.test(l)); return i >= 0 ? lines[i + 1] : undefined; };
  const stock = storeStockFromText(after(/^find in-store$/i));
  const collectAt = lines.findIndex((l) => /collect|delivered to store/i.test(l));
  const note = collectAt >= 0 ? [lines[collectAt], lines[collectAt + 1]].filter(Boolean).join(': ') : undefined;
  if (!stock && !note) return undefined;
  return { stock: stock ?? 'unknown', ...(note && { note }) };
}

/**
 * Officeworks. JSON-LD has price and GTIN, but its availability says InStock even
 * when the page shows "Unavailable Online", so stock comes from the buy button.
 */
export const officeworks: Extractor = {
  id: 'officeworks',
  store: 'Officeworks',
  matches: (url) => hostIs(url, 'officeworks.com.au'),
  isProductUrl: (url) => url.pathname.includes('/p/'),
  search: cardSearch({
    gtin: true, // a barcode search finds the product (checked 2026-12-04)
    url: (s) => `https://www.officeworks.com.au/shop/officeworks/search?q=${q(s)}`,
    cards: '[data-ref^="product-tile-"]',
    title: '[data-ref^="product-name-"]',
    price: '[class*="ProductTileV2styles__Price-"]',
    isProductUrl: (url) => url.pathname.includes('/p/'),
  }),
  extract(doc, url) {
    if (!url.pathname.includes('/p/')) return null;
    const buy = clean(doc.querySelector('[class*="AddButtonWrapper"]')?.textContent);
    let stock = stockFromText(buy);
    if (!stock && /notify me when available/i.test(clean(doc.querySelector('[class*="NotifyMeButton"]')?.textContent))) stock = 'out_of_stock';
    return { isProduct: true, stock, storeStock: yourStore(doc) };
  },
};
