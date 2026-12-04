import { stripUrl } from './dom.ts';
import { extract } from './extract.ts';
import { extractorFor, storeNameFor } from './registry.ts';
import type { SearchOutcome, SearchResult } from './types.ts';

/** Most results kept per search: the first page's best matches. */
export const MAX_RESULTS = 10;

/**
 * Read a store's search results page (or the product page a search jumped to).
 * Runs in the server's browser like `extract`, so it sees the rendered page.
 *
 * Results are only ever links to the store's own product pages (the extractor's
 * `isProductUrl`), without query strings, duplicates or sponsored placements.
 */
export function search(doc: Document, href: string): SearchOutcome {
  const url = new URL(href);
  const ex = extractorFor(url);
  const base = { store: storeNameFor(url), extractor: ex?.id ?? 'generic', landedOnProduct: false };
  if (!ex?.search) return { ...base, ok: false, error: 'not_searchable', results: [] };

  // An exact match often skips the results page and opens the product itself.
  if (ex.isProductUrl?.(url)) {
    const r = extract(doc, href);
    if (r.ok && r.product.title) {
      const p = r.product;
      return { ...base, ok: true, landedOnProduct: true, results: [{ url: stripUrl(p.canonicalUrl ?? href), title: p.title!, priceCents: p.priceCents, mpn: p.mpn, gtin: p.gtin }] };
    }
  }

  const seen = new Set<string>();
  const results: SearchResult[] = [];
  for (const r of ex.search.results(doc, url)) {
    let u: URL;
    try { u = new URL(r.url, url); } catch { continue; }
    if (!ex.matches(u) || (ex.isProductUrl && !ex.isProductUrl(u))) continue;
    const key = stripUrl(u.href);
    if (seen.has(key) || !r.title) continue;
    seen.add(key);
    results.push({ ...r, url: key });
    if (results.length >= MAX_RESULTS) break;
  }
  return { ...base, ok: results.length > 0, error: results.length ? undefined : 'no_results', results };
}
