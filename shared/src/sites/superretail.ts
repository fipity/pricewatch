import { clean, hostIs } from '../dom.ts';
import { storeStockFromText } from '../stock.ts';
import { parsePriceCents } from '../money.ts';
import { jsonLdNodes } from '../generic/jsonld.ts';
import { memberPairs, priceAt } from './_helpers.ts';
import type { Extractor, StoreStock } from '../types.ts';
import { cardSearch, q } from './_search.ts';

/**
 * Super Retail Group stores (Salesforce Commerce Cloud): BCF, Rebel and
 * Supercheap Auto. Products are /p/<slug>/<id>.html or /p/<slug>-<id>.html and
 * JSON-LD has price, "was" price, stock and GTIN, so the site extractor only
 * names the store and gates the URL. Club/member prices are ignored: the price
 * tracked is the one everyone pays.
 */
/**
 * "(Your store)" on the product page: the box around it lists this product as
 * available, low stock or unavailable there. Products with options show none
 * until one is chosen.
 */
function yourStore(doc: Document): StoreStock | undefined {
  const box = doc.querySelector('.your-store')?.closest('[data-products]');
  if (!box) return undefined;
  let d: { available?: unknown[]; unavailable?: unknown[]; lowStock?: unknown[] } = {};
  try { d = JSON.parse(box.getAttribute('data-products') ?? '{}'); } catch { /* the text below decides */ }
  if (d.lowStock?.length) return { stock: 'in_stock', note: 'Low stock' };
  if (d.available?.length) return { stock: 'in_stock' };
  if (d.unavailable?.length) return { stock: 'out_of_stock' };
  const stock = storeStockFromText(clean(box.querySelector('.text-status')?.textContent));
  return stock && { stock };
}

/**
 * Member prices (rebel Active, Club BCF, Supercheap Club): JSON-LD's
 * priceSpecification has one valid for a member tier beside the regular one;
 * else the page's "Member Price" beside the sale price.
 */
function memberOffers(doc: Document) {
  const out: { memberCents: number; regularCents: number }[] = [];
  for (const n of jsonLdNodes(doc)) {
    const offers = Array.isArray(n.offers) ? n.offers : n.offers ? [n.offers] : [];
    for (const o of offers) {
      const specs: Record<string, unknown>[] = Array.isArray(o?.priceSpecification) ? o.priceSpecification : [];
      const member = parsePriceCents(specs.find((s) => s.validForMemberTier)?.price as string | undefined);
      const regular = parsePriceCents(specs.find((s) => !s.validForMemberTier)?.price as string | undefined);
      if (member !== undefined && regular !== undefined) out.push({ memberCents: member, regularCents: regular });
    }
  }
  return [...out, ...memberPairs(doc.querySelectorAll('.product-price.has-memberprice'), (b) => priceAt(b, '.member-price .text-club-price'), (b) => priceAt(b, '.price-sales'))];
}

const srg = (id: string, store: string, domain: string): Extractor => ({
  id, store,
  matches: (url) => hostIs(url, domain),
  isProductUrl: (url) => /^\/p\/.+\.html$/.test(url.pathname),
  search: cardSearch({
    url: (s) => `https://www.${domain}/search?q=${q(s)}`,
    cards: '#search-result-items li.grid-tile',
    title: '.product-name',
    price: '.product-sales-price, .price-sales',
    isProductUrl: (url) => /^\/p\/.+\.html$/.test(url.pathname),
  }),
  extract: (doc, url) => (/^\/p\/.+\.html$/.test(url.pathname) ? { isProduct: true, storeStock: yourStore(doc), memberOffers: memberOffers(doc) } : null),
});

export const bcf = srg('bcf', 'BCF', 'bcf.com.au');
export const rebel = srg('rebel', 'Rebel', 'rebelsport.com.au');
export const supercheap = srg('supercheap', 'Supercheap Auto', 'supercheapauto.com.au');
