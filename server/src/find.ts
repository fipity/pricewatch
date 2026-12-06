// Finding the same product at other stores: which stores, what to search for,
// and how sure we are that a search result is the same product. Pure functions;
// the job that runs searches is in finder.ts.
import { extractorFor, extractors, formatCents, type Extractor, type ProductData, type SearchResult } from '@pricewatch/shared';
import { nameSimilarity, normGtin, normMpn, specConflict, tokens, tokensNorm, TITLE_THRESHOLD } from './match.ts';
import type { GroupRow, ItemRow } from './repo.ts';

// ---------- stores ----------

export interface Section {
  id: string; label: string; stores: string[];
  /**
   * Narrow stores: ticked by default only for a product already listed at one
   * of them. Searching a pet shop for a graphics card wastes a find's time.
   */
  optIn?: boolean;
  /** Other stores whose products also tick an opt-in section (a drill at Bunnings: Tools). */
  alsoFor?: string[];
}

/** Searchable stores, grouped so whole sections can be ticked or cleared. */
export const SECTIONS: Section[] = [
  { id: 'tech', label: 'PC and tech', stores: ['scorptec', 'centrecom', 'umart', 'ple', 'msy'] },
  { id: 'home', label: 'Electronics and home', stores: ['jbhifi', 'goodguys', 'officeworks', 'appliancesonline', 'bunnings', 'myer', 'target', 'costco', 'davidjones'] },
  { id: 'outdoor', label: 'Outdoor and sport', stores: ['bcf', 'rebel', 'supercheap', 'anaconda', 'kathmandu', 'macpac'] },
  // Cameras and lenses overlap with what JB Hi-Fi and The Good Guys sell: ticked like the rest.
  { id: 'cameras', label: 'Cameras', stores: ['camerahouse', 'teds'] },
  { id: 'health', label: 'Health and beauty', stores: ['chemistwarehouse', 'priceline'], optIn: true },
  { id: 'pets', label: 'Pets', stores: ['petbarn'], optIn: true },
  { id: 'auto', label: 'Auto parts', stores: ['repco', 'autobarn'], optIn: true, alsoFor: ['supercheap'] },
  { id: 'tools', label: 'Tools', stores: ['sydneytools'], optIn: true, alsoFor: ['bunnings'] },
  { id: 'craft', label: 'Craft and sewing', stores: ['spotlight'], optIn: true },
  { id: 'furniture', label: 'Furniture', stores: ['ikea'], optIn: true },
  { id: 'general', label: 'General', stores: ['amazon-au'] },
];

export const searchable = (): Extractor[] => extractors.filter((e) => e.search);
export const searchableById = (id: string) => searchable().find((e) => e.id === id);

/** Sections holding only searchable stores; a searchable store missing from SECTIONS lands in "General". */
export function sections(): Section[] {
  const ids = new Set(searchable().map((e) => e.id));
  const listed = new Set(SECTIONS.flatMap((s) => s.stores));
  return SECTIONS.map((s) => ({
    ...s,
    stores: [...s.stores.filter((id) => ids.has(id)), ...(s.id === 'general' ? [...ids].filter((id) => !listed.has(id)) : [])],
  })).filter((s) => s.stores.length);
}

/** Extractor ids of the stores a product is already tracked at. */
export function storesOf(items: ItemRow[]): Set<string> {
  const out = new Set<string>();
  for (const i of items) { try { const e = extractorFor(new URL(i.url)); if (e) out.add(e.id); } catch { /* bad URL: no store */ } }
  return out;
}

/** Stores in opt-in sections this product has no listing in (nor at their `alsoFor` stores). */
export function optedOut(inGroup: Set<string>): Set<string> {
  return new Set(SECTIONS.filter((s) => s.optIn && ![...s.stores, ...(s.alsoFor ?? [])].some((id) => inGroup.has(id))).flatMap((s) => s.stores));
}

/**
 * Stores ticked by default: every searchable store, minus the ones the user
 * unticked last time (`off`), minus the ones this product is already at,
 * minus opt-in sections the product has no listing in.
 */
export function defaultStores(inGroup: Set<string>, off: Set<string>): string[] {
  const optOut = optedOut(inGroup);
  return searchable().map((e) => e.id).filter((id) => !inGroup.has(id) && !off.has(id) && !optOut.has(id));
}

// ---------- the product being looked for ----------

export interface Profile {
  name: string;
  titles: string[];
  gtins: Set<string>;
  mpns: Set<string>;
  /** As written on a listing, for search boxes (normalised forms are for comparing). */
  rawGtin: string | null;
  rawMpn: string | null;
  brand: string | null;
  /** Price to compare candidates with: cheapest in stock, else cheapest known. */
  priceCents: number | null;
}

export function profileOf(g: GroupRow, items: ItemRow[]): Profile {
  const priced = items.filter((i) => i.price_cents !== null);
  const pool = priced.filter((i) => i.stock !== 'out_of_stock');
  const price = (pool.length ? pool : priced).map((i) => i.price_cents!).sort((a, b) => a - b)[0] ?? null;
  const rawMpn = [g.mpn, ...items.map((i) => i.mpn)].find((m) => normMpn(m)) ?? null;
  const rawGtin = [g.gtin, ...items.map((i) => i.gtin)].find((x) => normGtin(x)) ?? null;
  return {
    name: g.name,
    titles: [g.name, ...items.map((i) => i.title)],
    gtins: new Set([g.gtin, ...items.map((i) => i.gtin)].map(normGtin).filter(Boolean)),
    mpns: new Set([g.mpn, ...items.map((i) => i.mpn)].map(normMpn).filter(Boolean)),
    rawGtin: rawGtin ? rawGtin.replace(/\D/g, '') : null,
    rawMpn: rawMpn?.trim() ?? null,
    brand: items.map((i) => i.brand).find((b) => b && b.trim()) ?? null,
    priceCents: price,
  };
}

// ---------- queries ----------

export type QueryKind = 'mpn' | 'gtin' | 'title';
export interface Query { kind: QueryKind; q: string }

const COLOURS = new Set(['black', 'white', 'silver', 'grey', 'gray', 'blue', 'red', 'green', 'yellow', 'pink', 'purple', 'gold', 'rose', 'orange', 'brown', 'beige', 'navy', 'charcoal', 'graphite', 'midnight', 'starlight', 'teal', 'cream', 'ivory', 'porcelain', 'obsidian', 'hazel', 'lavender', 'mint', 'sage', 'copper', 'bronze', 'champagne', 'deep', 'cosmic', 'space', 'jet', 'matte', 'gloss', 'glossy']);
const FILLER = /^(the|and|with|for|in|of|a|an|to|by|new|genuine|original|official|free|shipping|delivery|australian|stock|au|aus|version|model|colour|color|edition|pack|bundle|online|buy)$/i;

/**
 * A short search phrase from a listing title: the part before " - " or " | "
 * (stores put marketing after it), without bracketed text, colours and filler,
 * brand first, at most 7 words. Numbers and sizes stay: they name the model.
 */
export function cleanTitle(title: string, brand?: string | null): string {
  let t = title.split(/\s[-–—|]\s|,\s/)[0]!;
  if (t.split(/\s+/).length < 3) t = title; // the first part was too short to search for
  t = t.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[“”"″]/g, 'in ').replace(/[^\p{L}\p{N}.+/&'-]+/gu, ' ');
  const words = t.split(/\s+/).filter((w) => w && !COLOURS.has(w.toLowerCase()) && !FILLER.test(w) && !/^[-&/+.]+$/.test(w));
  const b = brand?.trim().split(/\s+/)[0];
  if (b && !words.some((w) => w.toLowerCase() === b.toLowerCase())) words.unshift(b.length <= 3 ? b.toUpperCase() : b[0]!.toUpperCase() + b.slice(1).toLowerCase());
  return words.slice(0, 7).join(' ');
}

/** What to search for at a store, best first: model number, barcode (where the store's search takes one), name. */
export function queriesFor(p: Profile, ex: Extractor): Query[] {
  const out: Query[] = [];
  if (p.rawMpn) out.push({ kind: 'mpn', q: p.rawMpn });
  if (p.rawGtin && ex.search?.gtin) out.push({ kind: 'gtin', q: p.rawGtin });
  const longest = [...p.titles].sort((a, b) => b.length - a.length)[0] ?? p.name;
  const title = cleanTitle(p.name.length >= 12 ? p.name : longest, p.brand);
  if (title && !out.some((q) => q.q.toLowerCase() === title.toLowerCase())) out.push({ kind: 'title', q: title });
  return out;
}

// ---------- scoring ----------

/** Search results scoring at least this are opened to confirm them. */
export const OPEN_THRESHOLD = 0.45;
/** Pages opened per store (all queries together), to keep a find short and polite. */
export const MAX_OPENS_PER_STORE = 3;
export const OPENS_PER_QUERY = 2;

export type MatchKind = 'strong' | 'possible';
export type Reason = 'gtin' | 'mpn' | 'title';
export type Flag = 'price_far' | 'variant' | 'not_new' | 'unconfirmed';

/** Ex-demo, refurbished, used, open-box listings: not the same buy as a new one. */
const NOT_NEW = /\b(ex[- ]?demo|demo (unit|stock)|refurb(ished)?|renewed|open[- ]box|pre[- ]?owned|second[- ]hand|used)\b/i;

export interface Candidate { title: string; gtin?: string | null; mpn?: string | null; brand?: string | null; priceCents?: number | null }

/** How alike a search result (or product page) is to the product: 1 = same barcode, 0.95 = same model number, else name similarity. */
export function scoreCandidate(p: Profile, c: Candidate): { score: number; reason: Reason; gtinConflict: boolean } {
  const g = normGtin(c.gtin);
  if (g && p.gtins.has(g)) return { score: 1, reason: 'gtin', gtinConflict: false };
  const gtinConflict = !!g && p.gtins.size > 0;
  const m = normMpn(c.mpn);
  const theirs = tokensNorm(c.title);
  if ((m && p.mpns.has(m)) || [...p.mpns].some((x) => theirs.has(x)) || (m && p.titles.some((t) => tokensNorm(t).has(m)))) {
    return { score: 0.95, reason: 'mpn', gtinConflict };
  }
  const sim = Math.max(...p.titles.map((t) => nameSimilarity(c.title, t)));
  return { score: Math.round(sim * 100) / 100, reason: 'title', gtinConflict };
}

/** "RYOBI ONE+" and "Ryobi" are the same brand: compare first words. */
const brandWord = (b: string | null | undefined) => (b ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/)[0] ?? '';

/** Same brand, as far as we can tell: equal brand fields, or our brand in their title. Unknown brands don't count against. */
export function sameBrand(p: Profile, c: Candidate): boolean {
  const ours = brandWord(p.brand);
  if (!ours) return true;
  const theirs = brandWord(c.brand);
  if (theirs) return theirs === ours || theirs.startsWith(ours) || ours.startsWith(theirs);
  return tokens(c.title).has(ours) || c.title.toLowerCase().includes(ours);
}

const colours = (t: string) => new Set([...tokens(t)].filter((w) => COLOURS.has(w) && !['deep', 'cosmic', 'space', 'jet', 'matte', 'gloss', 'glossy'].includes(w)));

/** Different size, capacity or colour named in the two titles. */
export function isVariant(a: string, b: string): boolean {
  if (specConflict(a, b)) return true;
  const A = colours(a), B = colours(b);
  return A.size > 0 && B.size > 0 && ![...A].some((c) => B.has(c));
}

export interface Verdict { match: MatchKind; reason: Reason; score: number; flags: Flag[] }

/**
 * Decide whether a candidate is the product. Strong: same barcode or model
 * number. Possible: similar name and the same brand. A different barcode on
 * both sides rules out a name-only match. Null: not the product.
 * `confirmed` is false when the product page couldn't be opened (search card only).
 */
export function judge(p: Profile, c: Candidate, confirmed: boolean): Verdict | null {
  const s = scoreCandidate(p, c);
  let match: MatchKind;
  if (s.reason !== 'title') match = 'strong';
  else if (s.gtinConflict || s.score < TITLE_THRESHOLD || !sameBrand(p, c)) return null;
  else match = 'possible';
  const flags: Flag[] = [];
  if (p.priceCents && c.priceCents && (c.priceCents > p.priceCents * 2.5 || c.priceCents < p.priceCents * 0.4)) flags.push('price_far');
  if (p.titles.some((t) => isVariant(t, c.title))) flags.push('variant');
  if (NOT_NEW.test(c.title) && !p.titles.some((t) => NOT_NEW.test(t))) flags.push('not_new');
  if (!confirmed) flags.push('unconfirmed');
  return { match, reason: s.reason, score: s.score, flags };
}

/** Search results worth opening, best first (at most `limit`). */
export function toOpen(p: Profile, results: SearchResult[], limit: number): (SearchResult & { score: number })[] {
  return results
    .map((r) => ({ ...r, score: scoreCandidate(p, r).score }))
    .filter((r) => r.score >= OPEN_THRESHOLD)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** A found listing, as shown and as tracked. */
export interface Found extends Verdict {
  storeId: string; store: string; url: string; title: string;
  product: Partial<ProductData>;
}

// ---------- how long it takes ----------

export interface Timing { loadSeconds: number; gapSeconds: number; concurrency: number }

/** A store page load on the server (13-22 s in the live run of 2026-12-04). */
export const LOAD_SECONDS = 20;
export const timingOf = (cfg: { DOMAIN_GAP_SECONDS: number; CHECK_CONCURRENCY: number }): Timing =>
  // The gap after each hit has up to 50 % jitter: 25 % on average.
  ({ loadSeconds: LOAD_SECONDS, gapSeconds: cfg.DOMAIN_GAP_SECONDS * 1.25, concurrency: cfg.CHECK_CONCURRENCY });

/**
 * Page loads a store usually needs: each of its queries, plus about two
 * results opened. (Live run, 5 stores: 16 loads, 1 to 6 per store.)
 */
export const expectedLoads = (queries: number) => queries + 2;

/**
 * Seconds until a find is done, given the loads each unfinished store still
 * needs. Loads run one at a time (per CHECK_CONCURRENCY) across stores, and
 * each store waits its gap between its own loads, so whichever is longer
 * wins: all loads in a row, or the busiest store's loads with gaps between.
 */
export function estimateSeconds(remaining: number[], t: Timing): number {
  const left = remaining.filter((n) => n > 0);
  if (!left.length) return 0;
  const serial = left.reduce((a, b) => a + b, 0) * t.loadSeconds / t.concurrency;
  const most = Math.max(...left);
  const chain = most * t.loadSeconds + (most - 1) * t.gapSeconds;
  return Math.round(Math.max(serial, chain));
}

// ---------- the "finished" alert ----------

const short = (t: string) => (t.length > 80 ? t.slice(0, 77) + '…' : t);

/** Title and message for the ntfy alert at the end of a find. */
export function foundText(name: string, found: { store: string; priceCents: number | null; match: MatchKind; flags: Flag[]; tracked: boolean }[], searched: number, failed: string[]) {
  const fresh = found.filter((f) => !f.tracked);
  const stores = new Set(fresh.map((f) => f.store));
  const lines: string[] = [];
  let title: string;
  if (stores.size) {
    // "Cheapest" only among listings that look like the same new product: no
    // variants, ex-demo or bundles; same barcode or model number if there are any.
    const clean = fresh.filter((f) => f.priceCents !== null && !f.flags.some((x) => x !== 'unconfirmed'));
    const sure = clean.filter((f) => f.match === 'strong');
    const priced = (sure.length ? sure : clean).sort((a, b) => a.priceCents! - b.priceCents!);
    title = `Found: ${short(name)}`;
    lines.push(`At ${stores.size} other store${stores.size === 1 ? '' : 's'}${priced[0] ? `, cheapest ${formatCents(priced[0].priceCents!)} at ${priced[0].store}` : ''}`);
    const strong = new Set(fresh.filter((f) => f.match === 'strong').map((f) => f.store)).size;
    if (strong) lines.push(`${strong} with the same barcode or model number`);
    lines.push('Tick the ones to track.');
  } else {
    title = `Not found elsewhere: ${short(name)}`;
    lines.push(`Searched ${searched} store${searched === 1 ? '' : 's'}: no matching listings.`);
  }
  if (failed.length) lines.push(`Couldn't search: ${failed.join(', ')}`);
  return { title, message: lines.join('\n') };
}
