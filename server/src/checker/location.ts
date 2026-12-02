import type { BrowserContext, Page } from 'playwright';

/** Sets the shopper's location (POSTCODE) for a store before its page loads. */
export type LocationSetter = (ctx: BrowserContext, page: Page, url: URL) => Promise<void>;

/*
 * Not wired up yet (see docs/PROGRESS.md, phase 2 "POSTCODE"). Findings, 2026-12:
 * - Every store already geolocates the server by IP; that sets the default
 *   delivery area / store.
 * - Officeworks keeps location in OW_* cookies, but re-applies the IP location
 *   on each page load, so presetting cookies doesn't stick.
 * - Bunnings keeps a defaultStoreId cookie; its store lookup API is behind a
 *   Cloudflare challenge for automated browsers.
 * - JB Hi-Fi and The Good Guys only take a postcode through their page UI.
 */
export function locationSetter(_postcode: string | undefined): LocationSetter | undefined {
  return undefined;
}
