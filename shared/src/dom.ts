/**
 * DOM helpers. Extractors must run in a real browser AND in happy-dom (tests),
 * so only use layout-free APIs: textContent, getAttribute, querySelector.
 * Never innerText, getComputedStyle or offsetParent (scripts/lint-dom.mjs checks).
 */
export const clean = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();

export const text = (root: ParentNode, sel: string): string | undefined => {
  const el = root.querySelector(sel);
  const t = el ? clean(el.textContent) : '';
  return t || undefined;
};

export const attr = (root: ParentNode, sel: string, name: string): string | undefined => {
  const v = root.querySelector(sel)?.getAttribute(name);
  return v ? v.trim() : undefined;
};

export const meta = (doc: Document, key: string): string | undefined =>
  attr(doc, `meta[property="${key}"]`, 'content') ?? attr(doc, `meta[name="${key}"]`, 'content');

export function absUrl(href: string | undefined, base: URL): string | undefined {
  if (!href) return undefined;
  try { return new URL(href, base).href; } catch { return undefined; }
}

/** URL without query string or hash: the stable form used to identify a listing. */
export function stripUrl(href: string): string {
  try { const u = new URL(href); u.search = ''; u.hash = ''; return u.href; } catch { return href; }
}

/** True when the URL's host is `domain` or a subdomain of it. */
export const hostIs = (url: URL, domain: string): boolean => url.hostname === domain || url.hostname.endsWith('.' + domain);
