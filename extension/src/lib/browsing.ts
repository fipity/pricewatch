// Prices from your own browsing: when a tracked product's page is open, read
// it with the shared extractor and send what it showed to the server. Brave
// only lets the extension see (and read) pages of stores you allowed, one
// permission per store; nothing else is looked at.
import { sameListing } from '../../../shared/src/urls.ts';
import { ApiError, call } from './api.ts';
import { readTab, type PageProduct } from './page.ts';
import type { ObserveResult, Watched } from './types.ts';

/** The server refuses more often than this anyway; no need to ask. */
export const OBSERVE_EVERY_MS = 10 * 60_000;
/** How long the list of tracked pages is trusted before asking the server again. */
export const WATCH_TTL_MS = 10 * 60_000;
const RECENT_MAX = 10;

// ---------- permission per store ----------

/** Match pattern for a store's pages: the domain and its subdomains (www., m.). */
export const storePattern = (domain: string) => `https://*.${domain}/*`;

export async function canRead(domain: string): Promise<boolean> {
  try { return await chrome.permissions.contains({ origins: [storePattern(domain)] }); } catch { return false; }
}

/**
 * Ask Brave for these stores. Call it straight from a click handler, before
 * any await: the request needs the click ("user gesture").
 */
export const allowStores = (domains: string[]) => chrome.permissions.request({ origins: domains.map(storePattern) });
export const disallowStore = (domain: string) => chrome.permissions.remove({ origins: [storePattern(domain)] });

// ---------- on/off ----------

export async function browseUpdatesOn(): Promise<boolean> {
  const s = await chrome.storage.local.get('browseUpdates');
  return s.browseUpdates !== false;
}
export const setBrowseUpdates = (on: boolean) => chrome.storage.local.set({ browseUpdates: on });

// ---------- tracked pages ----------

interface WatchCache { at: number; items: Watched[] }

/** The tracked listings (from the cache, refreshed when older than WATCH_TTL_MS or when asked). */
export async function watched(refresh = false): Promise<Watched[]> {
  const { watch } = await chrome.storage.local.get('watch') as { watch?: WatchCache };
  if (!refresh && watch && Date.now() - watch.at < WATCH_TTL_MS) return watch.items;
  try {
    const { items } = await call<{ items: Watched[] }>('GET', '/api/items/watch', undefined, { timeoutMs: 10_000 });
    await chrome.storage.local.set({ watch: { at: Date.now(), items } satisfies WatchCache });
    return items;
  } catch {
    return watch?.items ?? []; // server unreachable: keep using the last list
  }
}

/** The tracked listing this page is (shared/src/urls.ts sameListing). */
export function listingFor(url: string, items: Watched[]): Watched | undefined {
  return items.find((i) => sameListing(i.url, url));
}

// ---------- reading a page ----------

export interface Reading { itemId: number; url: string; at: string; outcome: 'recorded' | 'unchanged' | 'skipped' | 'unreadable' | 'error'; detail?: string; priceCents?: number | null; alerts?: string[] }

async function sentRecently(itemId: number): Promise<boolean> {
  const { sent } = await chrome.storage.session.get('sent') as { sent?: Record<string, number> };
  return !!sent?.[itemId] && Date.now() - sent[itemId]! < OBSERVE_EVERY_MS;
}
async function markSent(itemId: number) {
  const { sent = {} } = await chrome.storage.session.get('sent') as { sent?: Record<string, number> };
  for (const [k, t] of Object.entries(sent)) if (Date.now() - t >= OBSERVE_EVERY_MS) delete sent[k];
  sent[itemId] = Date.now();
  await chrome.storage.session.set({ sent });
}

/** A usable reading: a price, or a page that says it's out of stock (prices are often hidden then). */
const usable = (r: PageProduct) => r.ok || (r.error === 'price_not_found' && r.product?.stock === 'out_of_stock');

/**
 * Read a tracked listing's page in this tab and send it. `force` skips this
 * browser's own 10-minute memory (the server still applies its rule).
 */
export async function observeTab(tabId: number, item: Watched, opts: { force?: boolean; retryMs?: number } = {}): Promise<Reading | null> {
  if (!opts.force && ((await sentRecently(item.id)) || (item.lastSeenAt && Date.now() - Date.parse(item.lastSeenAt) < OBSERVE_EVERY_MS))) return null;
  let r = await readTab(tabId);
  // Some stores fill the price in after the page has loaded.
  if (!usable(r) && r.error === 'price_not_found') {
    await new Promise((res) => setTimeout(res, opts.retryMs ?? 2500));
    r = await readTab(tabId);
  }
  const base = { itemId: item.id, url: r.url ?? item.url, at: new Date().toISOString() };
  if (!usable(r)) return remember({ ...base, outcome: 'unreadable', detail: r.error ?? 'cant_read' });
  // Navigated to another page meanwhile: not this listing's reading.
  if (r.url && !sameListing(item.url, r.url)) return null;
  const p = r.product!;
  await markSent(item.id);
  try {
    const res = await call<ObserveResult>('POST', `/api/items/${item.id}/observe`, {
      url: r.url ?? item.url, priceCents: p.priceCents ?? null, wasPriceCents: p.wasPriceCents ?? null, stock: p.stock, currency: p.currency,
      imageUrl: p.imageUrl ?? null, gtin: p.gtin ?? null, mpn: p.mpn ?? null, sku: p.sku ?? null, brand: p.brand ?? null,
      seller: p.seller ?? null, shipsFrom: p.shipsFrom ?? null, availability: p.availability ?? null, marketplace: p.marketplace ?? null,
      // Always sent (null: none on the page), so the server knows this reader reads member prices.
      memberPriceCents: p.memberPriceCents ?? null,
    });
    return remember(res.recorded
      ? { ...base, outcome: res.changed ? 'recorded' : 'unchanged', priceCents: p.priceCents ?? null, alerts: res.alerts }
      : { ...base, outcome: 'skipped', detail: res.skipped });
  } catch (e) {
    return remember({ ...base, outcome: 'error', detail: e instanceof ApiError ? e.message : String(e) });
  }
}

/** The last few readings, for Options ("what has it done?"). */
async function remember(r: Reading): Promise<Reading> {
  const { recent = [] } = await chrome.storage.local.get('recent') as { recent?: Reading[] };
  await chrome.storage.local.set({ recent: [r, ...recent].slice(0, RECENT_MAX) });
  return r;
}
export async function recentReadings(): Promise<Reading[]> {
  return ((await chrome.storage.local.get('recent')) as { recent?: Reading[] }).recent ?? [];
}

