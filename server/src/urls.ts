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
  return u.href;
}
