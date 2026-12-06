/**
 * Sizes and unit prices (Round 6, phase 30): what a product contains, read
 * from its title ("Dog Food 13kg", "Sunscreen 50mL", "24 x 375mL", "60
 * Tablets"), for prices per 100 g, per litre or each. Weight, volume and
 * counts with a word only. Lengths, data, power, inches, SPF and oil grades
 * aren't sizes, a weight range ("for dogs 7.6-15kg") isn't contents, and a
 * title naming two different sizes gives none. Whether a store's titles name
 * contents (not an appliance's capacity) is decided by the caller.
 */
export type SizeKind = 'weight' | 'volume' | 'count';
/** amount in grams, millilitres or items. */
export interface Size { kind: SizeKind; amount: number; text: string }

const UNIT: Record<string, { kind: SizeKind; mult: number }> = {
  mg: { kind: 'weight', mult: 0.001 }, g: { kind: 'weight', mult: 1 }, gm: { kind: 'weight', mult: 1 }, gram: { kind: 'weight', mult: 1 }, grams: { kind: 'weight', mult: 1 },
  kg: { kind: 'weight', mult: 1000 }, kgs: { kind: 'weight', mult: 1000 }, kilo: { kind: 'weight', mult: 1000 }, kilos: { kind: 'weight', mult: 1000 },
  ml: { kind: 'volume', mult: 1 }, millilitre: { kind: 'volume', mult: 1 }, millilitres: { kind: 'volume', mult: 1 },
  l: { kind: 'volume', mult: 1000 }, lt: { kind: 'volume', mult: 1000 }, ltr: { kind: 'volume', mult: 1000 }, litre: { kind: 'volume', mult: 1000 }, litres: { kind: 'volume', mult: 1000 }, liter: { kind: 'volume', mult: 1000 },
};
const COUNT_WORDS = 'pack|pk|packs|tablets|tabs|capsules|caps|softgels|sachets|pods|rolls|wipes|count|ct|pcs|pieces|bags|sheets|bars|cans|bottles';
const NUM = String.raw`(\d+(?:\.\d+)?)`;
const AMOUNT = new RegExp(String.raw`(?<![\w.\-–/])${NUM}\s?(${Object.keys(UNIT).join('|')})\b(?![\-–/]\d)`, 'gi');
const RANGE = new RegExp(String.raw`\d+(?:\.\d+)?\s?(?:kg|g)?\s?(?:-|–|to)\s?\d+(?:\.\d+)?\s?(?:kg|g)\b|\b(?:up to|under|over|for)\s+\d+(?:\.\d+)?\s?(?:kg|g)\b`, 'gi');
const MULTI = new RegExp(String.raw`(?<![\w.])(\d{1,3})\s?[x×]\s?${NUM}\s?(${Object.keys(UNIT).join('|')})\b|${NUM}\s?(${Object.keys(UNIT).join('|')})\s?[x×]\s?(\d{1,3})\b`, 'i');
const COUNT = new RegExp(String.raw`(?<![\w.])(\d{1,4})\s?-?\s?(?:${COUNT_WORDS})\b|\bpack of (\d{1,4})\b`, 'gi');

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, ''));
const show = (kind: SizeKind, amount: number) => kind === 'count' ? `${fmt(amount)} pack`
  : kind === 'weight' ? (amount >= 1000 ? `${fmt(amount / 1000)} kg` : `${fmt(amount)} g`)
  : amount >= 1000 ? `${fmt(amount / 1000)} L` : `${fmt(amount)} mL`;

export function parseSize(title: string | null | undefined): Size | null {
  if (!title) return null;
  const t = title.replace(RANGE, ' ');
  // "24 x 375mL", "354g x 12": the whole lot.
  const multi = MULTI.exec(t);
  if (multi) {
    const [n, amt, unit] = multi[1] ? [Number(multi[1]), Number(multi[2]), multi[3]!] : [Number(multi[6]), Number(multi[4]), multi[5]!];
    const u = UNIT[unit.toLowerCase()]!;
    if (n >= 2) return { kind: u.kind, amount: n * amt * u.mult, text: `${n} × ${show(u.kind, amt * u.mult)}` };
  }
  const amounts = [...t.matchAll(AMOUNT)].map((m) => { const u = UNIT[m[2]!.toLowerCase()]!; return { kind: u.kind, amount: Number(m[1]) * u.mult }; });
  const distinct = [...new Map(amounts.map((a) => [`${a.kind}:${a.amount}`, a])).values()];
  const counts = [...new Set([...t.matchAll(COUNT)].map((m) => Number(m[1] ?? m[2])))].filter((n) => n >= 2);
  if (distinct.length > 1 || counts.length > 1) return null; // two different sizes named: don't guess
  const one = distinct[0];
  if (one && one.amount > 0) {
    // "220g 6 pack": six of them.
    const n = counts[0];
    return n ? { kind: one.kind, amount: one.amount * n, text: `${n} × ${show(one.kind, one.amount)}` } : { ...one, text: show(one.kind, one.amount) };
  }
  if (counts[0]) return { kind: 'count', amount: counts[0], text: show('count', counts[0]) };
  return null;
}

/** The unit a set of sizes is compared in: per kg / L once any is 1 kg / 1 L or more, else per 100 g / 100 mL; counts each. */
export function unitBase(kind: SizeKind, amounts: number[]): { per: string; amount: number } {
  if (kind === 'count') return { per: 'each', amount: 1 };
  const big = amounts.some((a) => a >= 1000);
  return kind === 'weight' ? (big ? { per: 'kg', amount: 1000 } : { per: '100 g', amount: 100 }) : big ? { per: 'L', amount: 1000 } : { per: '100 mL', amount: 100 };
}

/** Price per base, in cents (rounded): `priceCents` for `size`, per `base`. */
export const unitCents = (priceCents: number, size: Size, base: { amount: number }) => Math.round((priceCents * base.amount) / size.amount);

/**
 * Stores whose titles name what's in the pack (from the phase 30 survey of
 * fixtures, finds and live titles). Elsewhere a size in a title is mostly a
 * capacity (an 8 kg washer, a 1.7 L kettle, a 7.2 L air fryer) or a spec, so
 * no unit price. Auto stores: fluids only (not a 1.8 kg hammer or a 20 L jerry can).
 */
const CONTENTS: Record<string, 'all' | 'fluids'> = {
  'chemistwarehouse.com.au': 'all', 'priceline.com.au': 'all', 'petbarn.com.au': 'all',
  'repco.com.au': 'fluids', 'supercheapauto.com.au': 'fluids', 'autobarn.com.au': 'fluids',
};
const FLUID = /\b(oil|fluid|coolant|additive|cleaner|wash|wax|polish|grease|treatment|antifreeze|degreaser|flush|lubricant|protectant|shampoo|conditioner|sealant|primer)\b/i;
const CAPACITY = /\b(bowl|fountain|feeder|dispenser|container|jerry|bucket|tank|drum|funnel|cooler|kettle|backpack|bin)s?\b/i;

/** The contents size of a listing, where its store's titles name contents; else null. */
export function contentsSize(domain: string, title: string | null | undefined): Size | null {
  const kind = CONTENTS[domain.replace(/^www\./, '')];
  if (!kind || !title || CAPACITY.test(title)) return null;
  if (kind === 'fluids' && !FLUID.test(title)) return null;
  const s = parseSize(title);
  return s && (kind === 'all' || s.kind === 'volume') ? s : null;
}
