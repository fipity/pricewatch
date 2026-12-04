import type { GroupRow, ItemRow } from './repo.ts';

export type MatchReason = 'gtin' | 'mpn' | 'title';
export interface Suggestion { groupId: number; reason: MatchReason; score: number }
export interface Candidate { title: string; gtin?: string | null; mpn?: string | null; url?: string | null }

/** GTIN-8/12/13/14 compare equal regardless of leading zeros (UPC-A 0123… = EAN-13 00123…). */
export const normGtin = (g: string | null | undefined) => {
  const d = (g ?? '').replace(/\D/g, '').replace(/^0+/, '');
  return d.length >= 7 ? d : '';
};
/** Model numbers: case and punctuation don't matter ("GA05662-AU" = "ga05662au"). */
export const normMpn = (m: string | null | undefined) => {
  const v = (m ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  // Too short or purely numeric short codes match too much by accident.
  return v.length >= 4 && !/^\d{1,5}$/.test(v) ? v : '';
};

const STOP = new Set(['the', 'and', 'with', 'for', 'in', 'of', 'a', 'an', 'to', 'by', 'new', 'au', 'aus', 'australia', 'version', 'pack', 'edition', 'colour', 'color', 'model', '&', '-', '|', 'buy', 'online']);

/** Title → set of meaningful tokens. Numbers with units stay together ("34in", "240w", "2m"). */
export function tokens(title: string): Set<string> {
  const t = title.toLowerCase()
    .replace(/["“”″]/g, 'in')
    .replace(/(\d)\s*(inches|inch)\b/g, '$1in')
    .replace(/(\d)\s+(in|w|m|mm|cm|gb|tb|l|litre|hz|v|ah|kg|g)\b/g, '$1$2')
    .replace(/[^a-z0-9.+]+/g, ' ');
  return new Set(t.split(' ').map((w) => w.replace(/^\.+|\.+$/g, '')).filter((w) => w.length > 1 && !STOP.has(w)));
}

const SPEC = /^(\d+(?:\.\d+)?)(in|w|m|mm|cm|gb|tb|l|litre|hz|v|ah|kg|g)$/;
/** Sizes/capacities by unit, e.g. { in: ['65'], ah: ['4'] }. */
function specs(t: Set<string>) {
  const out = new Map<string, Set<number>>();
  for (const w of t) { const m = SPEC.exec(w); if (m) out.set(m[2]!, (out.get(m[2]!) ?? new Set()).add(Number(m[1]))); }
  return out;
}
/** True when both titles state the same kind of spec with different values (55" vs 65", 2Ah vs 4Ah). */
export function specConflict(a: string, b: string) {
  const A = specs(tokens(a)), B = specs(tokens(b));
  for (const [unit, va] of A) { const vb = B.get(unit); if (vb && ![...va].some((v) => vb.has(v))) return true; }
  return false;
}

/**
 * Dice coefficient on tokens, with tokens containing digits (model numbers, sizes)
 * counting double. Conflicting sizes or capacities make it 0: a different variant.
 */
export function titleSimilarity(a: string, b: string): number {
  return specConflict(a, b) ? 0 : nameSimilarity(a, b);
}

/** The same score without the variant veto: finding other stores flags variants instead of hiding them. */
export function nameSimilarity(a: string, b: string): number {
  const A = tokens(a), B = tokens(b);
  const w = (t: string) => (/\d/.test(t) ? 2 : 1);
  let inter = 0, total = 0;
  for (const t of A) { total += w(t); if (B.has(t)) inter += 2 * w(t); }
  for (const t of B) total += w(t);
  return total ? inter / total : 0;
}

export const TITLE_THRESHOLD = 0.55;

/**
 * Suggest existing groups the candidate listing might belong to: GTIN first,
 * then model number (also found inside other listings' titles), then title
 * similarity. Best first, at most `limit`.
 */
export function suggestGroups(c: Candidate, groups: GroupRow[], itemsByGroup: Map<number, ItemRow[]>, limit = 3): Suggestion[] {
  const gtin = normGtin(c.gtin);
  const mpn = normMpn(c.mpn);
  const out: Suggestion[] = [];
  for (const g of groups) {
    const items = (itemsByGroup.get(g.id) ?? []).filter((i) => i.url !== c.url);
    if (!items.length) continue;
    const gtins = new Set([g.gtin, ...items.map((i) => i.gtin)].map(normGtin).filter(Boolean));
    const mpns = new Set([g.mpn, ...items.map((i) => i.mpn)].map(normMpn).filter(Boolean));
    if (gtin && gtins.has(gtin)) { out.push({ groupId: g.id, reason: 'gtin', score: 1 }); continue; }
    if (mpn && (mpns.has(mpn) || items.some((i) => tokensNorm(i.title).has(mpn)))) { out.push({ groupId: g.id, reason: 'mpn', score: 0.95 }); continue; }
    // Our model number found in their title, or theirs in ours.
    const ours = tokensNorm(c.title);
    if ([...mpns].some((m) => ours.has(m))) { out.push({ groupId: g.id, reason: 'mpn', score: 0.9 }); continue; }
    // Different barcodes on both sides means different products, however similar the names.
    if (gtin && gtins.size && !gtins.has(gtin)) continue;
    const score = Math.max(titleSimilarity(c.title, g.name), ...items.map((i) => titleSimilarity(c.title, i.title)));
    if (score >= TITLE_THRESHOLD) out.push({ groupId: g.id, reason: 'title', score: Math.round(score * 100) / 100 });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Title tokens normalised like model numbers, for spotting an MPN inside a title. */
export function tokensNorm(title: string): Set<string> {
  return new Set(title.toUpperCase().split(/[\s,()/|]+/).map((t) => t.replace(/[^A-Z0-9]/g, '')).filter((t) => t.length >= 4));
}
