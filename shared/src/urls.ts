// Listing URLs, the same rules on the server and in the extension (which
// recognises tracked pages as you browse).

const TRACKING = /^(utm_|gclid$|fbclid$|msclkid$|ref$|ref_$|tag$|psc$|th$|_encoding$|spm$|srsltid$|dib|qid$|sr$|keywords$|crid$|sprefix$)/i;

/** Drop the hash and tracking parameters; keep the rest (e.g. Shopify ?variant=). */
export function normaliseUrl(href: string): string {
  const u = new URL(href);
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  if (/(^|\.)amazon\./.test(u.hostname)) {
    const asin = u.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/)?.[1];
    if (asin) { u.pathname = `/dp/${asin}`; u.search = ''; }
  }
  // SAP Commerce stores: a category path, then /p/<code>; the code alone opens the same page.
  const code = u.pathname.match(/\/p\/([A-Za-z0-9-]+)\/?$/)?.[1];
  if (code && /(^|\.)repco\.com\.au$/.test(u.hostname)) { u.pathname = `/p/${code}`; u.search = ''; }
  if (code && /(^|\.)autobarn\.com\.au$/.test(u.hostname) && u.pathname.startsWith('/ab/')) { u.pathname = `/ab/p/${code}`; u.search = ''; }
  return u.href;
}

/**
 * Is the page you're on (`visited`) the tracked listing (`tracked`, as stored:
 * normalised)? Tracking parameters and #hash never count. A listing stored
 * without a query also matches the same page with other parameters (eBay's
 * ?_trkparms=… from a search) and with or without the trailing slash; one
 * stored with a query (a Shopify ?variant=) must match exactly, and a page
 * with ?variant= isn't the plain listing. Amazon: by ASIN (normaliseUrl).
 */
export function sameListing(tracked: string, visited: string): boolean {
  let a: URL, b: URL;
  try { a = new URL(normaliseUrl(tracked)); b = new URL(normaliseUrl(visited)); } catch { return false; }
  if (a.href === b.href) return true;
  if (domainOf(a.hostname.toLowerCase()) !== domainOf(b.hostname.toLowerCase())) return false;
  if (a.search || b.searchParams.has('variant')) return false;
  const path = (u: URL) => u.pathname.replace(/\/+$/, '');
  return path(a) === path(b);
}

/**
 * Stores that block pricewatch's server (probed 2026-12-03, docs/PLAN.md round 2).
 * Their listings are browse-only: no server checks, prices from your own visits.
 */
export const BROWSE_ONLY_STORES: { domain: string; store: string }[] = [
  { domain: 'harveynorman.com.au', store: 'Harvey Norman' },
  { domain: 'kogan.com', store: 'Kogan' },
  { domain: 'dicksmith.com.au', store: 'Dick Smith' },
  { domain: 'ebay.com.au', store: 'eBay' },
  { domain: 'catch.com.au', store: 'Catch' },
  { domain: 'bigw.com.au', store: 'Big W' },
  { domain: 'binglee.com.au', store: 'Bing Lee' },
  { domain: 'kmart.com.au', store: 'Kmart' },
];

/** The blocking store a host belongs to (www., m. and other subdomains included). */
export function browseOnlyStore(hostname: string): { domain: string; store: string } | undefined {
  const h = hostname.toLowerCase();
  return BROWSE_ONLY_STORES.find((s) => h === s.domain || h.endsWith('.' + s.domain));
}

/** "www.jbhifi.com.au" → "jbhifi.com.au", as items.domain stores it. */
export const domainOf = (hostname: string) => hostname.replace(/^www\./, '');
