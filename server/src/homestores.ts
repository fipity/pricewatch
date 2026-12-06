import { readFileSync } from 'node:fs';
import type { BrowserContext } from 'playwright';
import type { DB } from './db.ts';
import { stateOf, type State } from './location.ts';

/**
 * Home stores (Round 6, phase 27): the store you pick per chain. Checks and finds
 * then load that chain's pages with its own store cookie, exactly what its store
 * picker sets, so the page shows stock at your store. Verified per chain in
 * phases 26–27 (cookie alone changed the store the page shows). Your choice is
 * kept only in this server's settings; alerts never name the store (ntfy has no
 * auth); store postcodes, never yours, go in the cookies that need one.
 */
export type Chain = 'repco' | 'officeworks' | 'supercheap' | 'bcf' | 'rebel';
export interface ChainInfo { id: Chain; name: string; domain: string; origin: string }
export interface HomeStore { id: string; name: string; postcode: string; state: State }

export const CHAINS: ChainInfo[] = [
  { id: 'officeworks', name: 'Officeworks', domain: 'officeworks.com.au', origin: 'https://www.officeworks.com.au' },
  { id: 'repco', name: 'Repco', domain: 'repco.com.au', origin: 'https://www.repco.com.au' },
  { id: 'supercheap', name: 'Supercheap Auto', domain: 'supercheapauto.com.au', origin: 'https://www.supercheapauto.com.au' },
  { id: 'bcf', name: 'BCF', domain: 'bcf.com.au', origin: 'https://www.bcf.com.au' },
  { id: 'rebel', name: 'Rebel', domain: 'rebelsport.com.au', origin: 'https://www.rebelsport.com.au' },
];

interface ListFile { checked: string; chains: Record<string, { id: string; name: string; postcode: string }[]> }
const FILE = JSON.parse(readFileSync(new URL('./data/home-stores.json', import.meta.url), 'utf8')) as ListFile;

/** Every store of a chain (tools/store-lists.mjs), with its state from its postcode. */
export const STORES: Record<Chain, HomeStore[]> = Object.fromEntries(CHAINS.map((c) => [c.id,
  (FILE.chains[c.id] ?? []).flatMap((s) => { const state = stateOf(s.postcode); return state ? [{ ...s, state }] : []; })])) as Record<Chain, HomeStore[]>;
export const STORES_CHECKED = FILE.checked;

const KEY = 'home_stores';
export type Choices = Partial<Record<Chain, string>>;

export function getChoices(db: DB): Choices {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY) as { value: string } | undefined;
  try { return r ? (JSON.parse(r.value) as Choices) : {}; } catch { return {}; }
}

/** Choose (or clear, with null) a chain's home store. Throws for a store the chain doesn't have. */
export function setChoice(db: DB, chain: Chain, storeId: string | null): Choices {
  if (storeId !== null && !STORES[chain].some((s) => s.id === storeId)) throw new Error(`no ${chain} store ${storeId}`);
  const next = { ...getChoices(db) };
  if (storeId === null) delete next[chain]; else next[chain] = storeId;
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify(next));
  return next;
}

export const chainOfDomain = (domain: string): ChainInfo | undefined => CHAINS.find((c) => domain === c.domain || domain.endsWith(`.${c.domain}`));

/** The home store for a listing's domain, when you chose one. */
export function homeStoreFor(db: DB, domain: string): (HomeStore & { chain: Chain }) | undefined {
  const chain = chainOfDomain(domain);
  const id = chain && getChoices(db)[chain.id];
  const s = id ? STORES[chain.id].find((x) => x.id === id) : undefined;
  return s && { ...s, chain: chain!.id };
}

/** The cookies each chain's own store picker sets (host-only on its www host, so the site's copy is the one replaced). */
export function cookiesFor(choices: Choices): { name: string; value: string; url: string }[] {
  const out: { name: string; value: string; url: string }[] = [];
  for (const c of CHAINS) {
    const s = STORES[c.id].find((x) => x.id === choices[c.id]);
    if (!s) continue;
    const add = (name: string, value: string) => out.push({ name, value, url: c.origin });
    if (c.id === 'repco') { add('repco-au-myStore', s.id); add('storeOL', 'true'); }
    else if (c.id === 'officeworks') {
      add('OW_STORE_NAME', s.id); add('OW_STORE_POSTCODE', s.postcode); add('OW_DELIVER_POSTCODE', s.postcode);
      add('OW_LOCATION_SOURCE', 'USER_SET'); add('LOCATION_IDENTIFIED', 'true');
    } else {
      // Super Retail Group: the store, and the flags that stop it looking one up from the IP.
      add(`preferredStore_${c.id}-au`, s.id); add('isGeoLocationCookie', 'true'); add('isGeoLocationSession', 'true');
    }
  }
  return out;
}

/** BrowserPool hook: every page load (checks and finds) gets your home stores' cookies. */
export const homeStoreHook = (db: DB) => async (ctx: BrowserContext) => {
  const cookies = cookiesFor(getChoices(db));
  if (cookies.length) await ctx.addCookies(cookies);
};
