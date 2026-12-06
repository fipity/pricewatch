// After you buy: what each store's own pages offer once you've bought something
// (change-of-mind returns, post-purchase price guarantees), the window that
// gives a purchase, and the alert when the price drops below what you paid.
// Policies read from each store's own pages on CHECKED (research notes in
// docs/PROGRESS.md, phase 23). Hints, not promises: stores decide each return.
import type { ItemRow } from './repo.ts';
import { formatCents } from '@pricewatch/shared';

const money = (c: number) => formatCents(c);

export const CHECKED = '2026-12-06';
/** A store with no stated time limit (Bunnings, most of Costco): price drops are watched this long. */
export const NO_LIMIT_WATCH_DAYS = 90;
/** A store whose policy wasn't found (or a marketplace seller's own): watched this long. */
export const NOT_FOUND_WATCH_DAYS = 30;

const DAY = 86_400_000;
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/**
 * A longer window for purchases between two dates (Christmas). Dates are
 * YYYY-MM-DD for one year only, or MM-DD with `yearly` for every year.
 * Either a number of days from purchase or a fixed last day (`until`, MM-DD
 * in the following year when yearly).
 */
export interface Extension { from: string; to: string; days?: number; until?: string; yearly?: boolean; label: string }

export interface ChangeOfMind {
  /** days: a number of days; no_limit: none stated; none: no change-of-mind returns; not_found: the pages don't say. */
  kind: 'days' | 'no_limit' | 'none' | 'not_found';
  days?: number;
  /** Counted from delivery (counted here from the day you bought it: the window may end a little later). */
  fromDelivery?: boolean;
  /** Short conditions, as the store's page puts them. */
  conditions: string[];
  extensions?: Extension[];
  /** Refunds the lesser of the price paid and today's price (Scorptec): a return can't recover a drop. */
  refundsLesser?: boolean;
  /** Brand-specific windows (Amazon: Apple-branded, 14 days). */
  brandDays?: { brand: string; days: number }[];
  /** Items a marketplace seller sells (or ships, at Amazon) go back to that seller under their own policy. */
  marketplaceToSeller?: boolean;
  /** A word on cases the window can't know (Costco: 90 days for TVs and appliances, any time for the rest). */
  note?: string;
}

export interface PriceGuarantee {
  days: number;
  /** "120% of the difference as store credit…" */
  text: string;
  requires: string;
  claim: string;
}

export interface AfterPolicy {
  domain: string; store: string; source: string; checked: string;
  /** The page's own date, when it shows one (The Good Guys' brochure: 2020). */
  pageDated?: string;
  changeOfMind: ChangeOfMind;
  priceGuarantee?: PriceGuarantee;
}

const A = (p: Omit<AfterPolicy, 'checked'>): AfterPolicy => ({ checked: CHECKED, ...p });

export const AFTER_POLICIES: AfterPolicy[] = [
  A({ domain: 'amazon.com.au', store: 'Amazon AU', source: 'https://www.amazon.com.au/gp/help/customer/display.html?nodeId=GKM69DUUYKQWKWX7',
    changeOfMind: { kind: 'days', days: 30, fromDelivery: true, marketplaceToSeller: true,
      conditions: ['Unopened and as received', '$7 return shipping is taken off the refund unless the page says "Free Returns" ($50 for large items)'],
      brandDays: [{ brand: 'Apple', days: 14 }],
      extensions: [{ from: '2026-11-01', to: '2026-12-31', until: '2027-01-31', label: 'holiday season' }] } }),
  A({ domain: 'jbhifi.com.au', store: 'JB Hi-Fi', source: 'https://www.jbhifi.com.au/pages/help-and-support/refunds-and-warranties-guide',
    changeOfMind: { kind: 'days', days: 30, conditions: ['Unused and unopened, packaging in good condition', 'Proof of purchase'],
      note: 'CDs, DVDs and games: 90 days' } }),
  A({ domain: 'thegoodguys.com.au', store: 'The Good Guys', source: 'https://www.thegoodguys.com.au/returns-refunds-and-repairs', pageDated: '2020 (its refunds brochure)',
    changeOfMind: { kind: 'days', days: 30, conditions: ['Unused and unopened, packaging in good condition', 'Delivery costs aren’t refunded'] },
    priceGuarantee: { days: 30, text: '120% of the difference as store credit when the price drops there or at an approved competitor',
      requires: 'Gold Service Extras bought in the same transaction', claim: 'Online claim form at thegoodguys.com.au/30-day-price-guarantee, with the lower price’s URL and date' } }),
  A({ domain: 'officeworks.com.au', store: 'Officeworks', source: 'https://www.officeworks.com.au/information/policies/return-policy', pageDated: '21 May 2026',
    changeOfMind: { kind: 'days', days: 30, conditions: ['In store only', 'Unused, as sold, in its original packaging', 'Receipt or online tax invoice', 'Photo ID for items over $50'] } }),
  A({ domain: 'bunnings.com.au', store: 'Bunnings', source: 'https://www.bunnings.com.au/policies/returns',
    changeOfMind: { kind: 'no_limit', marketplaceToSeller: true, conditions: ['Unused, in original packaging, saleable', 'Receipt or tax invoice for a refund (an exchange without one)'] } }),
  A({ domain: 'anacondastores.com', store: 'Anaconda', source: 'https://help.anacondastores.com/hc/en-au/articles/10466411231119-What-is-your-Returns-and-Exchange-policy',
    changeOfMind: { kind: 'days', days: 28, conditions: ['Unworn, unopened, unused, tags attached, original packaging', 'Proof of purchase'] } }),
  A({ domain: 'supercheapauto.com.au', store: 'Supercheap Auto', source: 'https://www.supercheapauto.com.au/customer-service/returns-refunds.html',
    changeOfMind: { kind: 'days', days: 30, conditions: ['Unused; a manufacturer-sealed pack unopened', 'Proof of purchase'],
      extensions: [{ from: '2026-11-01', to: '2026-12-26', days: 60, label: 'Christmas' }] } }),
  A({ domain: 'bcf.com.au', store: 'BCF', source: 'https://www.bcf.com.au/customer-service/returns.html',
    changeOfMind: { kind: 'days', days: 30, conditions: ['As new, with tags and packaging', 'Proof of purchase'],
      extensions: [{ from: '2026-11-01', to: '2026-12-26', days: 60, label: 'Christmas' }] } }),
  A({ domain: 'rebelsport.com.au', store: 'Rebel', source: 'https://www.rebelsport.com.au/help-centre/refunds-and-returns',
    changeOfMind: { kind: 'days', days: 30, conditions: ['Unused and unwashed (clothing unworn)', 'Original packaging, tags and seals', 'Proof of purchase'],
      extensions: [{ from: '2026-11-01', to: '2026-12-31', days: 60, label: 'holiday season' }] } }),
  A({ domain: 'myer.com.au', store: 'Myer', source: 'https://www.myer.com.au/content/returns-policy',
    changeOfMind: { kind: 'days', days: 30, marketplaceToSeller: true,
      conditions: ['Unused, sealed packaging or tags attached', 'Not clearance ("reduced to clear")', 'Proof of purchase; online orders are refunded (no exchange)'],
      extensions: [{ from: '11-01', to: '12-31', until: '01-31', yearly: true, label: 'Christmas' }] } }),
  A({ domain: 'appliancesonline.com.au', store: 'Appliances Online', source: 'https://www.appliancesonline.com.au/article/return-policy/',
    changeOfMind: { kind: 'days', days: 30, fromDelivery: true, conditions: ['Unopened, packaging completely intact (opened: store credit less 20%)', 'Not some agency brands (Miele, Liebherr, ASKO and others)'] } }),
  A({ domain: 'umart.com.au', store: 'Umart', source: 'https://www.umart.com.au/help/what-is-your-returns-policy-1073',
    changeOfMind: { kind: 'days', days: 30, conditions: ['Factory sealed (no broken seals or shrinkwrap)', 'Refund of the price paid, less delivery'] } }),
  A({ domain: 'scorptec.com.au', store: 'Scorptec', source: 'https://www.scorptec.com.au/warranty',
    changeOfMind: { kind: 'days', days: 30, refundsLesser: true, conditions: ['Unopened, under $1,000, not a special order, 3 units at most'] } }),
  A({ domain: 'target.com.au', store: 'Target', source: 'https://www.target.com.au/help/change-of-mind-return',
    changeOfMind: { kind: 'days', days: 60, conditions: ['Unused, unassembled, in its original packaging', 'Proof of purchase'], note: 'OnePass members: 365 days' } }),
  A({ domain: 'costco.com.au', store: 'Costco', source: 'https://www.costco.com.au/member-care/refunds-and-return/what-is-our-return-policy',
    changeOfMind: { kind: 'days', days: 90, conditions: ['Members only'], note: 'Most items any time; TVs, projectors, computers and major appliances within 90 days (counted here as 90 days for everything)' } }),
  A({ domain: 'centrecom.com.au', store: 'Centre Com', source: 'https://www.centrecom.com.au/warranty-and-returns',
    changeOfMind: { kind: 'none', conditions: [] } }),
  A({ domain: 'mwave.com.au', store: 'Mwave', source: 'https://www.mwave.com.au/policies/refund-policy',
    changeOfMind: { kind: 'none', conditions: [] } }),
  A({ domain: 'ple.com.au', store: 'PLE', source: 'https://www.ple.com.au/WarrantyReturns',
    changeOfMind: { kind: 'not_found', conditions: [] } }),

  // Round 5 stores (read 2026-12-06).
  A({ domain: 'chemistwarehouse.com.au', store: 'Chemist Warehouse', source: 'https://www.chemistwarehouse.com.au/help-centre/terms-and-policies/returns-policy',
    changeOfMind: { kind: 'days', days: 7, fromDelivery: true, marketplaceToSeller: true,
      conditions: ['Unopened, unused, in its original packaging', 'By mail only; shipping isn’t refunded', 'Not medicines, vitamins, baby formula, fragrances, food or gift cards'],
      note: '“Online Only” items from Marketplace Partners: 30 days from delivery' } }),
  A({ domain: 'priceline.com.au', store: 'Priceline', source: 'https://www.priceline.com.au/priceline-policies/returns-and-exchange-policy',
    changeOfMind: { kind: 'days', days: 30, fromDelivery: true,
      conditions: ['Unopened, unused, in its original packaging', 'Shipping isn’t refunded', 'Not medicines, vitamins, baby formula, food or items expiring within 3 months'],
      note: 'Paid OnePass members (linked to Pulse Rewards): 365 days' } }),
  A({ domain: 'petbarn.com.au', store: 'Petbarn', source: 'https://www.petbarn.com.au/terms-and-conditions', pageDated: '28 September 2026',
    changeOfMind: { kind: 'days', days: 30,
      conditions: ['Product and packaging in original condition', 'Proof of purchase', 'Delivery fees aren’t refunded for unwanted items', 'Not personalised items'],
      note: 'Dog and cat food: 45-day Taste Guarantee (exchange, or refund if nothing suits)' } }),
  A({ domain: 'kathmandu.com.au', store: 'Kathmandu', source: 'https://help.kathmandu.com.au/support/solutions/articles/51000039458-returns-policy', pageDated: '30 June 2025',
    changeOfMind: { kind: 'days', days: 60,
      conditions: ['Unused, in its original packaging with tags', 'Proof of purchase', 'Delivery isn’t refunded; you pay return postage', 'Not seconds or underwear'] } }),
  A({ domain: 'macpac.com.au', store: 'Macpac', source: 'https://www.macpac.com.au/returns.html',
    changeOfMind: { kind: 'days', days: 60,
      conditions: ['Unworn, unused, in its original packaging with tags', 'Proof of purchase', 'Delivery isn’t refunded; Australia Post returns cost $19.95', 'Not swimwear, underwear, socks, helmets, food or gas canisters'] } }),
  A({ domain: 'repco.com.au', store: 'Repco', source: 'https://www.repco.com.au/returns-policy',
    changeOfMind: { kind: 'days', days: 30,
      conditions: ['To a Repco store', 'Unused, in its original packaging, saleable', 'Proof of purchase', 'Not special orders'] } }),
  A({ domain: 'autobarn.com.au', store: 'Autobarn', source: 'https://autobarn.com.au/ab/pages/returns',
    changeOfMind: { kind: 'days', days: 14, fromDelivery: true,
      conditions: ['To an Autobarn store', 'Original condition and packaging', 'Receipt', 'Shipping isn’t refunded', 'Special orders, paint and clearance at its discretion'] } }),
  A({ domain: 'sydneytools.com.au', store: 'Sydney Tools', source: 'https://sydneytools.com.au/p/terms',
    changeOfMind: { kind: 'none', conditions: [], note: 'No change-of-mind returns, exchanges or refunds (terms, section 27)' } }),
  A({ domain: 'spotlightstores.com', store: 'Spotlight', source: 'https://help.spotlightstores.com/hc/en-au/articles/10779149058191-What-is-your-Returns-and-Exchange-policy',
    changeOfMind: { kind: 'days', days: 28,
      conditions: ['Original packaging and condition, unused', 'Proof of purchase', 'Not cut fabric, made-to-measure, Online Only or Supplier Direct orders'] } }),
  A({ domain: 'ikea.com', store: 'IKEA', source: 'https://www.ikea.com/au/en/customer-service/returns-claims/return-policy/',
    changeOfMind: { kind: 'days', days: 365,
      conditions: ['Unopened, unused, in its original packaging', 'Proof of purchase'],
      note: 'Mattresses: one exchange within 365 days' } }),
  A({ domain: 'davidjones.com', store: 'David Jones', source: 'https://www.davidjones.com/return-options',
    changeOfMind: { kind: 'days', days: 19,
      conditions: ['Online orders from 25 November 2026: refund or exchange, in store', 'Unused, unworn, in its original packaging', 'Not gift cards, personal care, food, pillows, quilts or personalised items'],
      note: 'Refunds are back “for a limited time”; store purchases are exchange only' } }),
  A({ domain: 'msy.com.au', store: 'MSY', source: 'https://www.msy.com.au/help/what-is-your-returns-policy-567',
    changeOfMind: { kind: 'days', days: 30,
      conditions: ['Factory sealed (unopened)', 'Delivery isn’t refunded', 'Not sale, open-box or custom PC items', 'Not guaranteed: at MSY’s discretion'] } }),
  A({ domain: 'camerahouse.com.au', store: 'Camera House', source: 'https://www.camerahouse.com.au/returns',
    changeOfMind: { kind: 'none', conditions: [], note: 'Exchange only (once, to the invoice value), within 14 days of receipt, unopened, in store' } }),
  A({ domain: 'teds.com.au', store: "Ted's Cameras", source: 'https://www.teds.com.au/pages/teds-14-day-exchange-policy',
    changeOfMind: { kind: 'none', conditions: [], note: '14-day exchange (at the original price) for other hardware; no change-of-mind refunds' } }),
];

const bare = (d: string) => d.replace(/^www\./, '');
export const afterPolicyFor = (domain: string) => AFTER_POLICIES.find((p) => bare(domain) === p.domain || bare(domain).endsWith('.' + p.domain));

/**
 * The window a purchase gets, fixed when it's recorded (a later policy change
 * or an expired extension doesn't rewrite it).
 */
export interface PurchaseWindow {
  kind: 'days' | 'no_limit' | 'none' | 'not_found' | 'seller';
  /** Last day for a change-of-mind return (inclusive), when there is one. */
  until: string | null;
  /** Last day price drops are alerted. */
  watchUntil: string | null;
  days: number | null;
  /** "Christmas": the extension that set `until`. */
  extension: string | null;
  fromDelivery: boolean;
  refundsLesser: boolean;
  conditions: string[];
  note: string | null;
  source: string | null;
  checked: string | null;
  /** Who sold it (Amazon's buy box) when bought. */
  seller: string | null;
  store: string;
  /** A post-purchase price guarantee that might apply (The Good Guys with Gold Service Extras). */
  guarantee: (PriceGuarantee & { until: string }) | null;
}

type Bought = Pick<ItemRow, 'domain' | 'store' | 'brand' | 'title' | 'marketplace' | 'seller' | 'ships_from'>;

export function windowFor(item: Bought, boughtOn: string): PurchaseWindow {
  const p = afterPolicyFor(item.domain);
  const base = { fromDelivery: false, refundsLesser: false, conditions: [] as string[], note: null, extension: null, days: null, seller: item.seller, store: item.store, guarantee: null };
  if (!p || p.changeOfMind.kind === 'not_found') {
    return { ...base, kind: 'not_found', until: null, watchUntil: addDays(boughtOn, NOT_FOUND_WATCH_DAYS), source: p?.source ?? null, checked: p?.checked ?? null };
  }
  const c = p.changeOfMind;
  const src = { source: p.source, checked: p.checked };
  // Sold by a marketplace seller (Amazon: and shipped by them): their own policy.
  const sellerShips = bare(item.domain) === 'amazon.com.au' ? item.marketplace === 1 && item.ships_from !== 'Amazon' : item.marketplace === 1;
  if (c.marketplaceToSeller && sellerShips) {
    return { ...base, ...src, kind: 'seller', until: null, watchUntil: addDays(boughtOn, NOT_FOUND_WATCH_DAYS) };
  }
  const g = p.priceGuarantee ? { ...p.priceGuarantee, until: addDays(boughtOn, p.priceGuarantee.days) } : null;
  if (c.kind === 'none') return { ...base, ...src, kind: 'none', until: null, watchUntil: null, guarantee: g };
  if (c.kind === 'no_limit') {
    return { ...base, ...src, kind: 'no_limit', until: null, watchUntil: addDays(boughtOn, NO_LIMIT_WATCH_DAYS), conditions: c.conditions, note: c.note ?? null, guarantee: g };
  }
  const text = `${item.brand ?? ''} ${item.title}`.toLowerCase();
  const brand = c.brandDays?.find((b) => new RegExp(`(^|[^a-z])${b.brand.toLowerCase()}([^a-z]|$)`).test(text));
  const days = brand?.days ?? c.days!;
  let until = addDays(boughtOn, days);
  let extension: string | null = null;
  for (const x of brand ? [] : c.extensions ?? []) {
    const y = Number(boughtOn.slice(0, 4));
    const [from, to] = x.yearly ? [`${y}-${x.from}`, `${y}-${x.to}`] : [x.from, x.to];
    if (boughtOn < from || boughtOn > to) continue;
    const ext = x.until ? (x.yearly ? `${y + (x.until < x.from ? 1 : 0)}-${x.until}` : x.until) : addDays(boughtOn, x.days!);
    if (ext > until) { until = ext; extension = x.label; }
  }
  const watchUntil = g && g.until > until ? g.until : until;
  return { ...base, ...src, kind: 'days', until, watchUntil, days, extension, fromDelivery: !!c.fromDelivery, refundsLesser: !!c.refundsLesser,
    conditions: c.conditions, note: brand ? `${brand.brand}-branded items: ${brand.days} days` : c.note ?? null, guarantee: g };
}

/** "2 Jan", or "2 Jan 2028" outside the year of `ref`. */
export function dayText(date: string, ref?: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const s = d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return ref && ref.slice(0, 4) !== date.slice(0, 4) && Math.abs(Date.parse(date) - Date.parse(ref)) > 300 * DAY ? `${s} ${date.slice(0, 4)}` : s;
}

/** One line on what the store offers: "Officeworks takes change-of-mind returns for 30 days (until 2 Jan): …". */
export function windowLine(w: PurchaseWindow, today: string): string {
  const conds = w.conditions.length ? `: ${w.conditions.join('; ')}` : '';
  switch (w.kind) {
    case 'days': {
      if (w.refundsLesser) return `${w.store} refunds the lesser of what you paid and today’s price, so a return won’t get the drop back`;
      const ended = today > w.until!;
      const span = w.extension ? `until ${dayText(w.until!, today)} (${w.extension} returns)` : `for ${w.days} days${w.fromDelivery ? ' from delivery' : ''} (${ended ? 'ended' : 'until'} ${dayText(w.until!, today)}${w.fromDelivery ? ', counted from the day you bought it' : ''})`;
      return ended ? `${w.store}’s change-of-mind returns ended ${dayText(w.until!, today)}` : `${w.store} takes change-of-mind returns ${span}${conds}`;
    }
    case 'no_limit': return `${w.store} takes change-of-mind returns with no time limit on its page${conds}`;
    case 'none': return `${w.store} doesn’t take change-of-mind returns`;
    case 'seller': return `Sold by ${w.seller ?? 'a marketplace seller'}: the seller’s own returns policy applies (pricewatch hasn’t read it)`;
    case 'not_found': return `${w.store}’s change-of-mind returns policy wasn’t found on its pages`;
  }
}

/** Short form for a listing: "returns until 2 Jan", "returns ended 2 Jan", "no change-of-mind returns". */
export function windowShort(w: PurchaseWindow, today: string): string {
  switch (w.kind) {
    case 'days': return w.refundsLesser ? 'returns refund today’s price' : `returns ${today > w.until! ? 'ended' : 'until'} ${dayText(w.until!, today)}`;
    case 'no_limit': return 'returns: no time limit stated';
    case 'none': return 'no change-of-mind returns';
    case 'seller': return 'returns: the seller’s policy';
    case 'not_found': return 'returns policy not found';
  }
}

/** A return within the window would get the drop back. */
export const canRecover = (w: PurchaseWindow, today: string) =>
  (w.kind === 'days' && !w.refundsLesser && today <= w.until!) || w.kind === 'no_limit';

export interface PurchaseDrop {
  item: Pick<ItemRow, 'id' | 'title' | 'store' | 'url' | 'seller'>;
  paidCents: number; boughtOn: string; nowCents: number; window: PurchaseWindow; today: string;
  /** Cheaper listings of the product elsewhere (unflagged, in stock, fresh), cheapest first. */
  elsewhere: { store: string; priceCents: number }[];
}

/**
 * The lines of the "down since you bought it" alert: what happened, what the
 * store offers, and (The Good Guys with Gold Service Extras only) a guarantee
 * that covers a lower price there or elsewhere.
 */
export function purchaseDropLines(d: PurchaseDrop): string[] {
  const down = d.paidCents - d.nowCents;
  const lines = [`${money(d.nowCents)} at ${d.item.store} now; you paid ${money(d.paidCents)} on ${dayText(d.boughtOn, d.today)} (down ${money(down)}).`];
  lines.push(`${windowLine(d.window, d.today)}.`);
  const g = d.window.guarantee;
  if (g && d.today <= g.until) {
    // Its approved-competitor list couldn't be read: another store's price is only an "if".
    const other = d.elsewhere[0];
    const also = other ? ` ${other.store} has it for ${money(other.priceCents)}: if it’s on the approved list, about ${money(Math.round((d.paidCents - other.priceCents) * 1.2))}.` : '';
    lines.push(`If you bought Gold Service Extras with it: ${d.window.store} gives ${g.text} within ${g.days} days (until ${dayText(g.until, d.today)}), about ${money(Math.round(down * 1.2))} for its own drop.${also} ${g.claim}.`);
  }
  if (d.window.seller && d.item.seller && d.item.seller !== d.window.seller) lines.push(`Sold by ${d.item.seller} now (you bought from ${d.window.seller}).`);
  return lines;
}
