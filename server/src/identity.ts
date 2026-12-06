// Wrong-product warnings: listings filed under a product they aren't (another
// model of the family, a different barcode). Built on pricematch's identity().
import type { ItemRow } from './repo.ts';
import { identity, models } from './pricematch.ts';
import { normGtin, normMpn } from './match.ts';

type Ident = Pick<ItemRow, 'title' | 'gtin' | 'mpn'>;

/** What "It's the same product" was said about: asked again if the barcode or model number changes. */
export const identitySig = (i: Pick<ItemRow, 'gtin' | 'mpn'>) => `${normGtin(i.gtin)}|${normMpn(i.mpn)}`;
const okd = (i: Pick<ItemRow, 'gtin' | 'mpn' | 'identity_ok'>) => !!i.identity_ok && i.identity_ok === identitySig(i);

/**
 * The words that differ, as written ("barcode 4548736162624", "WH-1000XM5"),
 * when two listings are clearly different items: different barcodes, or two
 * models of one family. Two unrelated-looking model numbers aren't enough for
 * a warning: stores mix maker models and part numbers for one product (Google
 * TV Streamer: "GRS6B" at Amazon, "GA05662-AU" at Officeworks). Hints stay
 * stricter (pricematch identity()).
 */
export function conflictParts(a: Ident, b: Ident): { mine: string; theirs: string } | null {
  if (identity(a, b) !== 'conflict') return null;
  const ga = normGtin(a.gtin), gb = normGtin(b.gtin);
  if (ga && gb && ga !== gb) return { mine: `barcode ${a.gtin!.trim()}`, theirs: `barcode ${b.gtin!.trim()}` };
  // Two models of one family in the titles or model numbers: the pair sharing the longest start.
  let best: { x: string; y: string; n: number } | null = null;
  for (const x of models(a)) for (const y of models(b)) {
    let n = 0; while (n < x.length && n < y.length && x[n] === y[n]) n++;
    if (x !== y && n >= 4 && (!best || n > best.n)) best = { x, y, n };
  }
  if (!best) return null;
  return { mine: asWritten(a, best.x), theirs: asWritten(b, best.y) };
}

/** A normalised model token back as the listing writes it ("WH1000XM5" → "WH-1000XM5"). */
function asWritten(i: Ident, norm: string): string {
  for (const w of [...i.title.split(/[\s,()/|]+/), i.mpn ?? '']) {
    const clean = w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    if (clean && clean.toUpperCase().replace(/[^A-Z0-9]/g, '') === norm) return clean;
  }
  return norm;
}

export interface Flag { reason: string; with: number[] }

/**
 * Listings of one product that may be a different item. A listing is flagged
 * when it conflicts with more of the others than it agrees with (by barcode or
 * model number); two listings that only disagree with each other are both
 * flagged. Pairs with a listing marked "It's the same product" (for its
 * current barcode and model number) don't count.
 */
export function productConflicts(items: ItemRow[]): Map<number, Flag> {
  const out = new Map<number, Flag>();
  for (const a of items) {
    if (okd(a)) continue;
    let agree = 0;
    const against: { b: ItemRow; parts: { mine: string; theirs: string } }[] = [];
    for (const b of items) {
      if (b.id === a.id || okd(b)) continue;
      const id = identity(a, b);
      const parts = id === 'conflict' ? conflictParts(a, b) : null;
      if (id === 'confirmed') agree++;
      else if (parts) against.push({ b, parts });
    }
    if (!against.length || against.length <= agree) continue;
    // The reason most of the disagreeing listings give.
    const counts = new Map<string, { parts: { mine: string; theirs: string }; n: number }>();
    for (const x of against) { const k = `${x.parts.mine}|${x.parts.theirs}`; const c = counts.get(k); if (c) c.n++; else counts.set(k, { parts: x.parts, n: 1 }); }
    const top = [...counts.values()].sort((p, q) => q.n - p.n)[0]!.parts;
    const others = against.length === 1 ? `on ${against[0]!.b.store}` : 'on the others';
    out.set(a.id, { reason: `${top.mine} here, ${top.theirs} ${others}`, with: against.map((x) => x.b.id) });
  }
  return out;
}

/** Would this listing (being added or found) be flagged in that product? */
export function wouldConflict(candidate: Ident & { url?: string | null }, items: ItemRow[]): string | null {
  if (!items.length) return null;
  const fake = { ...items[0]!, id: -1, url: candidate.url ?? '', title: candidate.title, gtin: candidate.gtin ?? null, mpn: candidate.mpn ?? null, identity_ok: null, store: 'this listing' } as ItemRow;
  return productConflicts([...items.filter((i) => i.url !== candidate.url), fake]).get(-1)?.reason ?? null;
}

/** The listings that count for "Cheapest", hints and compare: not flagged. */
export const unflagged = (items: ItemRow[]) => { const f = productConflicts(items); return items.filter((i) => !f.has(i.id)); };
