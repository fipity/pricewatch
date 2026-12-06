import { formatCents } from '@pricewatch/shared';
import { lastReadAt, type ItemRow } from './repo.ts';
import { normGtin, normMpn, tokensNorm } from './match.ts';
import { deliveryFor } from './delivery.ts';

/**
 * Price-match hints: "Officeworks beats this by 5%: show them $149 at JB Hi-Fi".
 *
 * The policies below were read from each store's own page on the date given
 * (docs/PROGRESS.md, phase 17, has what was read and what couldn't be). A store
 * gets hints only when its own page said what it does; a store we couldn't
 * read, or whose page has no policy, never gets one. Policies change, and a
 * store decides each claim on the day: a hint is a hint, not a promise.
 */

export const CHECKED = '2026-12-05';
/** A competitor's price older than this isn't a "current" price any store would accept. */
export const FRESH_DAYS = 3;
/** After this long, hints say how old the policy reading is. */
export const POLICY_STALE_DAYS = 180;

export type PolicyKind =
  | 'beat'          // beats by pct
  | 'beat_unstated' // says it beats, amount not stated
  | 'match'
  | 'may_match'     // "may price match": at the store's discretion
  | 'none'          // its own pages say there's no policy, or have none
  | 'unknown';      // couldn't read its page from here, or not checked

export interface Policy {
  domain: string;
  store: string;
  kind: PolicyKind;
  /** Beat by this many percent (beat only). */
  pct?: number;
  /** The page it came from (for 'none'/'unknown': the page that was tried). */
  source: string | null;
  checked: string;
  /** "Last updated" on the store's page, when it shows one. */
  pageDated?: string;
  /** One or two sentences, in our words. */
  summary: string;
  /** How to claim it. */
  claim?: string;
  /** Conditions worth knowing before asking, shown with the hint. */
  conditions?: string[];
  /** Which competitors count. */
  rules?: {
    /** The competitor needs a physical store in Australia (its website then counts too). */
    physicalStore?: boolean;
    /** Marketplace sellers don't count. */
    noMarketplace?: boolean;
    /** Membership-only prices (Costco, warehouse clubs) don't count. */
    noMembersOnly?: boolean;
    /** Only competitors on a .com.au domain (Petbarn). */
    auDomain?: boolean;
    /** These competitors (domains) are named as excluded. */
    excludes?: string[];
  };
  /** Brands the store says it won't match (checked against the listing's brand and title). */
  excludedBrands?: string[];
  /** Its own listings sold by marketplace sellers aren't covered: said in the hint. */
  ownMarketplaceExcluded?: string;
}

/** Round 5 stores were read a day later (docs/PROGRESS.md, phase 25). */
export const CHECKED_R5 = '2026-12-06';
const P = (p: Omit<Policy, 'checked'> & { checked?: string }): Policy => ({ checked: CHECKED, ...p });
const P5 = (p: Omit<Policy, 'checked'>): Policy => P({ ...p, checked: CHECKED_R5 });

export const POLICIES: Policy[] = [
  P({
    domain: 'officeworks.com.au', store: 'Officeworks', kind: 'beat', pct: 5,
    source: 'https://www.officeworks.com.au/information/policies/price-beat-guarantee', pageDated: 'Sep 2026',
    summary: 'Price Beat Guarantee: an identical item it stocks, in stock at a competitor (even on sale), is beaten by 5%. Eligible competitors are Australian retailers and Australian-based websites with local stock; online prices count with delivery to you.',
    claim: 'In an Officeworks store or by phone on 1300 633 423, not on its website. Bring the price and the manufacturer item number.',
    conditions: ['Their price including delivery', 'At most 2 per competitor offer', 'Not clearance, bundles, coupons, cashback, refurbished or grey imports'],
    rules: { noMarketplace: true, noMembersOnly: true },
  }),
  P({
    domain: 'bunnings.com.au', store: 'Bunnings', kind: 'beat', pct: 10,
    source: 'https://www.bunnings.com.au/policies/our-price-guarantee',
    summary: 'Price Guarantee: a competitor’s lower price (with GST and delivery) on the same in-stock item is beaten by 10%, in store and online.',
    claim: 'Ask a team member in store and show the competitor’s price; for online orders, use Bunnings’ online chat.',
    conditions: ['Their price including delivery', 'Not trade quotes, stock liquidations or commercial quantities'],
    ownMarketplaceExcluded: 'Not for items Bunnings Marketplace sellers sell (labelled “Marketplace” on the Bunnings page)',
  }),
  P({
    domain: 'anacondastores.com', store: 'Anaconda', kind: 'beat', pct: 10,
    source: 'https://help.anacondastores.com/hc/en-au/articles/10466096389007',
    summary: 'Lowest Price Guarantee: a competitor’s advertised price for an identical stocked product is beaten by 10%. The competitor needs a retail store in Australia (its website counts if it delivers to you).',
    claim: 'In an Anaconda store before you buy: not online, and not after buying.',
    conditions: ['Their price including delivery', 'Identical brand, model, year and colour', 'Not marketplaces, auctions, warehouses, clearance or cashback offers'],
    rules: { physicalStore: true, noMarketplace: true, noMembersOnly: true },
  }),
  P({
    domain: 'supercheapauto.com.au', store: 'Supercheap Auto', kind: 'beat_unstated',
    source: 'https://www.supercheapauto.com.au/customer-service/price-beat-guarantee.html',
    summary: 'Price Beat Guarantee: an identical or comparable product at a lower price (with delivery and all charges), in stock for delivery or same-day collection, is beaten. The page doesn’t say by how much.',
    claim: 'In store, or by web chat for online orders.',
    conditions: ['Their price including delivery', 'Not gift cards, trade quotes, closing-down sales, clearance or commercial quantities'],
  }),
  P({
    domain: 'bcf.com.au', store: 'BCF', kind: 'match',
    source: 'https://www.bcf.com.au/customer-service/price-match-guarantee.html',
    summary: 'Price Match Guarantee: an identical product (brand, model number and colour) sold cheaper by an Australian business with an ABN, in stock for delivery or same-day collection, is matched.',
    claim: 'In store, or online by web chat while logged in, with both product links.',
    conditions: ['Their price including delivery', 'Not clearance, trade quotes, commercial quantities or marketplace sellers'],
    rules: { noMarketplace: true },
  }),
  P({
    domain: 'rebelsport.com.au', store: 'Rebel', kind: 'match',
    source: 'https://www.rebelsport.com.au/help-centre/price-match',
    summary: 'Price Match Guarantee: an identical item (brand, colour, size and model) sold cheaper by a retailer operating in Australia (with an ABN), in store or online and in stock, is matched.',
    claim: 'In store, or by online chat.',
    conditions: ['Their price including delivery', 'Not clearance, closing-down sales, trade quotes, commercial quantities or marketplace sellers'],
    rules: { noMarketplace: true },
  }),
  P({
    domain: 'myer.com.au', store: 'Myer', kind: 'may_match',
    source: 'https://www.myer.com.au/content/competitive-pricing-policy',
    summary: 'Competitive Pricing Policy: Myer may match another Australian retail store’s price (in store or on its website) for an identical product in stock at both.',
    claim: 'In person at a Myer store, before you buy. Not for Myer online-only offers.',
    conditions: ['Only for products ranged in Myer stores', 'Not online-only shops, memberships, warehouses, clearance or coupons'],
    rules: { physicalStore: true, noMarketplace: true, noMembersOnly: true },
  }),
  P({
    domain: 'appliancesonline.com.au', store: 'Appliances Online', kind: 'match',
    source: 'https://www.appliancesonline.com.au/article/legendary-value-promise/',
    summary: 'Price Match Guarantee: a cheaper price advertised by an Australian retailer in the last 14 days, for an identical, new product it lists, is matched.',
    claim: 'By phone on 1300 000 500 or live chat (24/7).',
    conditions: ['Their price including delivery', 'Not auction, group-buying, daily-deal or clearance sites, run-out stock or grey imports', 'Not agency brands (Miele, ASKO, Liebherr, Weber and others)'],
    rules: { noMarketplace: true },
    excludedBrands: ['ASKO', 'Falcon', 'GE', 'Hoover', 'Miele', 'NEFF', 'Speed Queen', 'St George', 'V-ZUG', 'Weber', 'Liebherr'],
  }),
  P({
    domain: 'umart.com.au', store: 'Umart', kind: 'match',
    source: 'https://www.umart.com.au/help/price-matching-920',
    summary: 'Price matching: a product in stock at select Australian retailers for less is matched. Not international retailers or online marketplaces like Amazon or eBay.',
    claim: 'Through Umart’s contact form (Sales & Product Advice → Price Matching & Discounts).',
    conditions: ['Not pre-orders', 'Not with other Umart promotions, finance or buy-now-pay-later'],
    rules: { noMarketplace: true, excludes: ['amazon.com.au', 'ebay.com.au'] },
  }),

  // No policy on their own pages.
  P({ domain: 'scorptec.com.au', store: 'Scorptec', kind: 'none', source: 'https://support.scorptec.com.au/hc/en-au/articles/900000891603',
    summary: 'Its help centre says it has no official price matching policy, but its sales team will look at a better price if you ask.' }),
  P({ domain: 'thegoodguys.com.au', store: 'The Good Guys', kind: 'none', source: 'https://www.thegoodguys.com.au/30-day-price-guarantee',
    summary: 'No price match policy on its site. Its 30 Day Price Guarantee is store credit after buying, only with Gold Service Extras.' }),
  P({ domain: 'bigw.com.au', store: 'Big W', kind: 'none', source: null,
    summary: 'No standing policy: its November 2026 Black Friday Price Match Promise was announced as its first ever (Woolworths Group newsroom), for that sale only. Its own site couldn’t be read from here.' }),
  P({ domain: 'ple.com.au', store: 'PLE', kind: 'none', source: 'https://www.ple.com.au/FAQ', summary: 'No price match policy on its FAQ or terms pages.' }),
  P({ domain: 'centrecom.com.au', store: 'Centre Com', kind: 'none', source: 'https://www.centrecom.com.au/faqs', summary: 'No price match policy on its FAQ or terms pages.' }),
  P({ domain: 'mwave.com.au', store: 'Mwave', kind: 'none', source: 'https://www.mwave.com.au/pages/help', summary: 'No price match policy on its help or terms pages.' }),
  P({ domain: 'target.com.au', store: 'Target', kind: 'none', source: 'https://www.target.com.au/help/faqs', summary: 'No price match policy on its FAQ pages.' }),
  P({ domain: 'costco.com.au', store: 'Costco', kind: 'none', source: 'https://www.costco.com.au/terms-and-conditions', summary: 'No price match policy on its terms pages.' }),
  P({ domain: 'amazon.com.au', store: 'Amazon AU', kind: 'none', source: null, summary: 'No price match policy found on its help pages.' }),
  P({ domain: 'kmart.com.au', store: 'Kmart', kind: 'none', source: 'https://www.kmart.com.au/pricematch', summary: 'Its old price match address now opens the home page; no policy found on its help pages.' }),

  // Couldn't read their own page from here.
  P({ domain: 'harveynorman.com.au', store: 'Harvey Norman', kind: 'unknown', source: 'https://www.harveynorman.com.au/customer-service/price-match-guarantee',
    summary: 'Has a price guarantee page, but it blocks pricewatch’s server, so it hasn’t been read.' }),
  P({ domain: 'binglee.com.au', store: 'Bing Lee', kind: 'unknown', source: 'https://www.binglee.com.au/help/competitor-pricing-policy',
    summary: 'Has a competitor pricing policy page, but it blocks pricewatch’s server, so it hasn’t been read.' }),
  P({ domain: 'kogan.com', store: 'Kogan', kind: 'unknown', source: null, summary: 'Not checked (its help centre needs a login from here).' }),
  P({ domain: 'dicksmith.com.au', store: 'Dick Smith', kind: 'unknown', source: null, summary: 'Its own pages haven’t been checked yet.' }),
  P({ domain: 'ebay.com.au', store: 'eBay', kind: 'unknown', source: null, summary: 'Its own pages haven’t been checked yet (it is a marketplace).' }),
  P({ domain: 'catch.com.au', store: 'Catch', kind: 'unknown', source: null, summary: 'Its own pages haven’t been checked yet.' }),

  // Round 5 stores (read 2026-12-06).
  P5({
    domain: 'petbarn.com.au', store: 'Petbarn', kind: 'match',
    source: 'https://www.petbarn.com.au/price-guarantee',
    summary: 'Petbarn Price Guarantee: the everyday or sale price of an identical product in stock at an Australian competitor (a store, or a .com.au website) is matched at the time you buy.',
    claim: 'Before you buy: show a team member in store, or ask by LiveChat, on 1300 655 896 or at info@petbarn.com.au.',
    conditions: ['The display price, without delivery', 'Not repeat-delivery or subscription prices, coupons, cashback, bundles, clearance, short-dated stock or marketplace sites', 'Not prices below Petbarn’s cost'],
    rules: { auDomain: true, noMarketplace: true },
  }),
  P5({ domain: 'chemistwarehouse.com.au', store: 'Chemist Warehouse', kind: 'none', source: 'https://www.chemistwarehouse.com.au/help-centre/terms-and-policies/terms-and-conditions',
    summary: 'No price match policy on its terms, returns or help pages.' }),
  P5({ domain: 'priceline.com.au', store: 'Priceline', kind: 'none', source: 'https://www.priceline.com.au/priceline-policies',
    summary: 'No price match policy on its policies, terms of sale or FAQ pages.' }),
  P5({
    domain: 'macpac.com.au', store: 'Macpac', kind: 'match',
    source: 'https://www.macpac.com.au/price-match-guarantee.html',
    summary: 'Price Match Guarantee: an identical product sold cheaper by an Australian-based competitor (with an ABN), in stock for delivery or same-day collection, is matched.',
    claim: 'Show the lower price to Macpac staff in store; online orders by phone only.',
    conditions: ['Their price including delivery and all other charges', 'Not gift cards, trade quotes, clearance, commercial quantities or marketplace sellers'],
    rules: { noMarketplace: true },
  }),
  P5({
    domain: 'autobarn.com.au', store: 'Autobarn', kind: 'match',
    source: 'https://autobarn.com.au/ab/pages/lpg',
    summary: 'Low Price Guarantee: a competitor’s current advertised price for an identical product (brand, colour and model) in stock for immediate purchase is matched; for online orders, as a gift card for the difference.',
    claim: 'In an Autobarn store with the ad; online orders by email to online@autobarn.com.au with the receipt and the ad or link, on the day you buy.',
    conditions: ['Their price including delivery', 'Claim the same day you buy', 'Not member or club prices, clearance, bundles, or international, local or regional retailers and marketplaces'],
    rules: { noMarketplace: true, noMembersOnly: true },
  }),
  P5({
    domain: 'spotlightstores.com', store: 'Spotlight', kind: 'beat', pct: 10,
    source: 'https://help.spotlightstores.com/hc/en-au/articles/10779265313423-What-are-the-conditions-of-and-exclusions-from-the-Bargain-Guarantee',
    summary: 'Bargain Guarantee: a cheaper price on the identical item (brand, model, product code and colour), in stock at a competitor with a physical store in Australia, is beaten by 10%.',
    claim: 'In a Spotlight store; not available for online purchases.',
    conditions: ['Their price including delivery to you', 'The competitor has a store within 30 km, or delivers to you', 'Not warehouses, auctions, clearance, cashback or vouchers'],
    rules: { physicalStore: true, noMembersOnly: true, noMarketplace: true },
  }),
  P5({
    domain: 'sydneytools.com.au', store: 'Sydney Tools', kind: 'match',
    source: 'https://sydneytools.com.au/p/best-price-guarantee',
    summary: 'Best Price Guarantee: a cheaper price on an identical item (brand, colour and model number) in stock at an Australian authorised dealer with a physical store is matched.',
    claim: 'Before you buy: in a store, or online with the ad or link.',
    conditions: ['One item at a time', 'Delivery costs counted for an interstate competitor', 'Not marketplaces, online-only shops, promotions, clearance or trade quantities', 'Not Festool or Fein'],
    rules: { physicalStore: true, noMarketplace: true },
    excludedBrands: ['Festool', 'Fein'],
  }),
  P5({
    domain: 'davidjones.com', store: 'David Jones', kind: 'match',
    source: 'https://www.davidjones.com/price-promise',
    summary: 'Price Match Promise: a lower price for the identical item (brand, size and colour) in stock at an Australian retailer with a physical store (in store or on its website) is matched.',
    claim: 'Before you buy: ask in store, or by live chat online.',
    conditions: ['Not stand-alone online retailers, marketplace sellers, warehouses, outlets, clearance or auctions', 'Not loyalty points, vouchers, codes or membership discounts'],
    rules: { physicalStore: true, noMarketplace: true, noMembersOnly: true },
  }),
  P5({
    domain: 'msy.com.au', store: 'MSY', kind: 'match',
    source: 'https://www.msy.com.au/help/price-matching-1814',
    summary: 'Price matching: a product in stock at select Australian retailers for less is matched. Not international retailers or marketplaces like Amazon or eBay. (Its page is Umart’s, word for word: the same group.)',
    claim: 'Through MSY’s contact form (Sales & Product Advice → Price Matching & Discounts).',
    conditions: ['Not pre-orders or out-of-stock items', 'Not with other promotions, finance or buy-now-pay-later', 'Not below MSY’s cost'],
    rules: { noMarketplace: true, excludes: ['amazon.com.au', 'ebay.com.au'] },
  }),
  P5({
    domain: 'camerahouse.com.au', store: 'Camera House', kind: 'may_match',
    source: 'https://www.camerahouse.com.au/pricematch/43495/',
    summary: 'Request a Price Match (on each product page): your local Camera House store reviews each request case by case, with no guarantee it can match.',
    claim: 'The “Request a Price Match” link on the product page: the store or website and the product link, and your store.',
  }),
  P5({
    domain: 'teds.com.au', store: "Ted's Cameras", kind: 'may_match',
    source: 'https://www.teds.com.au/pages/pricing-policy',
    summary: 'Online Price Enquiry: for a lower advertised price on an Australian retailer’s website, Ted’s replies with its best online price. Not a guaranteed price match.',
    claim: 'The Price Enquiry button on the product page; replies can take up to two business days.',
    conditions: ['Online orders by phone or email only, not in its stores', 'Not items under $100, pre-orders, backorders or low stock'],
  }),
  // Round 6: no written policy anywhere on its site (660 pages in its sitemap,
  // help pages, terms of sale), but every product page asks for one.
  P5({
    domain: 'jbhifi.com.au', store: 'JB Hi-Fi', kind: 'may_match',
    source: 'https://www.jbhifi.com.au/pages/help-and-support/terms-of-sale',
    summary: '“Seen it cheaper? Ask for a JB Deal!” on every product page: JB decides each request itself. It has no written price-match policy (not in its help pages or terms of sale), so no conditions are known.',
    claim: 'Live chat or 13 52 44 (the banner on the product page), or ask in store.',
  }),
  P5({ domain: 'ikea.com', store: 'IKEA', kind: 'none', source: 'https://www.ikea.com/au/en/customer-service/returns-claims/',
    summary: 'No price match policy on its Australian customer service pages.' }),
  P5({ domain: 'kathmandu.com.au', store: 'Kathmandu', kind: 'none', source: 'https://help.kathmandu.com.au/support/search/solutions?term=price+match',
    summary: 'No price match policy in its help centre or website terms.' }),
  P5({ domain: 'repco.com.au', store: 'Repco', kind: 'none', source: 'https://www.repco.com.au/faq/price-policy',
    summary: 'No price match policy on its FAQ pages; its price policy says prices vary with the store you choose.' }),
];

/**
 * What kind of competitor a store is, for the policies' rules. physical: has
 * physical stores in Australia (null = not sure: rules needing one skip it).
 * marketplace: 'all' = every listing is a marketplace seller, 'some' = the store
 * also sells marketplace sellers' items (a hint then says "if sold by X itself").
 */
export interface Traits { physical: boolean | null; marketplace?: 'all' | 'some'; membersOnly?: boolean }
export const TRAITS: Record<string, Traits> = {
  'amazon.com.au': { physical: false, marketplace: 'some' },
  'ebay.com.au': { physical: false, marketplace: 'all' },
  'kogan.com': { physical: false, marketplace: 'some' },
  'dicksmith.com.au': { physical: false, marketplace: 'some' },
  'catch.com.au': { physical: false, marketplace: 'some' },
  'costco.com.au': { physical: true, membersOnly: true },
  'bunnings.com.au': { physical: true, marketplace: 'some' },
  'myer.com.au': { physical: true, marketplace: 'some' },
  'bigw.com.au': { physical: true, marketplace: 'some' },
  'mwave.com.au': { physical: null },
  'appliancesonline.com.au': { physical: null },
  ...Object.fromEntries(['officeworks.com.au', 'jbhifi.com.au', 'thegoodguys.com.au', 'harveynorman.com.au', 'binglee.com.au', 'kmart.com.au',
    'target.com.au', 'scorptec.com.au', 'umart.com.au', 'ple.com.au', 'centrecom.com.au', 'anacondastores.com', 'bcf.com.au',
    'rebelsport.com.au', 'supercheapauto.com.au', 'priceline.com.au', 'petbarn.com.au', 'kathmandu.com.au', 'macpac.com.au', 'repco.com.au', 'autobarn.com.au', 'sydneytools.com.au', 'spotlightstores.com', 'ikea.com', 'davidjones.com', 'msy.com.au', 'camerahouse.com.au', 'teds.com.au'].map((d) => [d, { physical: true }])),
  // "Online Only" items are sold by Marketplace Partners.
  'chemistwarehouse.com.au': { physical: true, marketplace: 'some' },
};

const bare = (d: string) => d.toLowerCase().replace(/^(www\d?|m)\./, '');
const lookup = <T>(table: Record<string, T> | Map<string, T>, domain: string): T | undefined => {
  const d = bare(domain);
  const get = (k: string) => (table instanceof Map ? table.get(k) : table[k]);
  for (let h = d; h.includes('.'); h = h.slice(h.indexOf('.') + 1)) { const v = get(h); if (v) return v; }
  return undefined;
};
const BY_DOMAIN = new Map(POLICIES.map((p) => [p.domain, p]));
export const policyFor = (domain: string): Policy | undefined => lookup(BY_DOMAIN, domain);
export const traitsFor = (domain: string): Traits => lookup(TRAITS, domain) ?? { physical: null };

const OFFERS: PolicyKind[] = ['beat', 'beat_unstated', 'match', 'may_match'];

/** Model-number-looking tokens of a listing: its MPN and title words with both letters and digits. */
export function models(i: Pick<ItemRow, 'title' | 'mpn'>): Set<string> {
  const out = new Set([...tokensNorm(i.title)].filter((t) => t.length >= 5 && /[A-Z]/.test(t) && /\d/.test(t)));
  const m = normMpn(i.mpn);
  if (m) out.add(m);
  return out;
}
const commonPrefix = (a: string, b: string) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n; };

/**
 * Are two listings of one product really the same item? A store checks the
 * model number before matching, so a hint needs that too.
 * - 'conflict': different barcodes, different model numbers, or titles naming
 *   two models of one family (WH-1000XM5 vs WH-1000XM6): no hint.
 * - 'confirmed': same barcode or model number (also one's model number in the
 *   other's title).
 * - 'unconfirmed': nothing to compare; the hint asks you to check.
 */
export function identity(a: Pick<ItemRow, 'title' | 'gtin' | 'mpn'>, b: Pick<ItemRow, 'title' | 'gtin' | 'mpn'>): 'confirmed' | 'unconfirmed' | 'conflict' {
  const ga = normGtin(a.gtin), gb = normGtin(b.gtin);
  if (ga && gb) return ga === gb ? 'confirmed' : 'conflict';
  const ma = normMpn(a.mpn), mb = normMpn(b.mpn);
  // Store codes often add a region or colour suffix ("WH1000XM6B", "GA05662-AU").
  const sameModel = (x: string, y: string) => x === y || (Math.min(x.length, y.length) >= 6 && (x.startsWith(y) || y.startsWith(x)) && Math.abs(x.length - y.length) <= 3);
  const A = models(a), B = models(b);
  if ([...A].some((x) => [...B].some((y) => sameModel(x, y)))) return 'confirmed';
  if (ma && mb) return 'conflict';
  // Same family, different model: a long shared start that then differs.
  if ([...A].some((x) => [...B].some((y) => commonPrefix(x, y) >= 4 && !sameModel(x, y)))) return 'conflict';
  return 'unconfirmed';
}

export interface Hint {
  /** The store that would match or beat (a listing you track there). */
  matcherItemId: number;
  matcherStore: string;
  matcherPriceCents: number;
  /** The cheaper listing you'd show them. */
  competitorItemId: number;
  competitorStore: string;
  competitorPriceCents: number;
  /**
   * The competitor's standard delivery for this item (delivery.ts), counted where
   * the policy compares "their price including delivery": 0 free, null not known.
   * Undefined where the policy doesn't count delivery.
   */
  competitorDeliveryCents?: number | null;
  kind: Exclude<PolicyKind, 'none' | 'unknown'>;
  pct: number | null;
  /** What you'd pay at the matcher: beat → competitor minus pct; match → the competitor's price; beat_unstated → under it. */
  resultCents: number;
  identity: 'confirmed' | 'unconfirmed';
  /** Extra things to check for this pair (marketplace sellers, an old reading, an old policy). */
  caveats: string[];
  /** When the competitor's price was last read (a visit, for browse-only stores). */
  competitorReadAt: string;
  competitorBrowseOnly: boolean;
  policy: { store: string; source: string | null; checked: string; claim: string | null; conditions: string[] };
  /** On the matcher's listing: "Myer has it for $389.95: Officeworks beats that by 5%, about $370.45". */
  text: string;
  /** On the competitor's listing, and in its alerts: "Officeworks beats this by 5%: show them $389.95 at Myer, about $370.45". */
  competitorText: string;
}

const money = (c: number) => formatCents(c);
const ageText = (ms: number) => { const h = ms / 3_600_000; return h < 1 ? 'under an hour' : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`; };

/** "beats that by 5%", "matches that", "may match that", "says it beats that". */
function offerPhrase(kind: Hint['kind'], pct: number | null, what: string) {
  if (kind === 'beat') return `beats ${what} by ${pct}%`;
  if (kind === 'beat_unstated') return `says it beats ${what}`;
  if (kind === 'match') return `matches ${what}`;
  return `may match ${what}`;
}

function resultPhrase(h: Pick<Hint, 'kind' | 'resultCents'>) {
  if (h.kind === 'beat') return `about ${money(h.resultCents)}`;
  if (h.kind === 'beat_unstated') return `under ${money(h.resultCents)}`;
  return money(h.resultCents);
}

/**
 * Hints for one product's listings. For each listing at a store with a policy,
 * the cheapest other listing that store's rules accept:
 * - in stock (exactly; "unknown" isn't enough), with a price under the
 *   matcher's, read within FRESH_DAYS;
 * - the matcher's listing has a price and isn't out of stock (the store must
 *   stock it);
 * - not a different model (see identity);
 * - allowed by the policy's competitor rules and brand exclusions.
 * Best (lowest result) first.
 */
/** The policy compares the competitor's price with delivery (its own words, recorded in conditions). */
export const countsDelivery = (p: Policy) => !!p.conditions?.some((c) => /^Their price including delivery/i.test(c));

export function hintsFor(items: ItemRow[], now = new Date()): Hint[] {
  const out: Hint[] = [];
  // Policies compare the prices everyone pays: member prices on neither side.
  const pub = (r: ItemRow) => r.public_price_cents ?? r.price_cents;
  for (const m of items) {
    const policy = policyFor(m.domain);
    if (!policy || !OFFERS.includes(policy.kind)) continue;
    const mp = pub(m);
    if (mp === null || m.stock === 'out_of_stock' || m.paused) continue;
    // Its own marketplace sellers' items aren't covered (Bunnings Marketplace).
    if (policy.ownMarketplaceExcluded && m.marketplace === 1) continue;
    const brandText = `${m.brand ?? ''} ${m.title}`.toLowerCase();
    if (policy.excludedBrands?.some((b) => new RegExp(`(^|[^a-z])${b.toLowerCase().replace(/[^a-z0-9]+/g, '[^a-z0-9]?')}([^a-z]|$)`).test(brandText))) continue;

    let best: Hint | null = null;
    for (const c of items) {
      if (c.id === m.id || bare(c.domain) === bare(m.domain) || c.paused) continue;
      const cp = pub(c);
      if (c.stock !== 'in_stock' || cp === null || cp >= mp) continue;
      // Where the policy counts delivery, the competitor's price is with its delivery (when known).
      const withDelivery = countsDelivery(policy);
      const fee = withDelivery ? deliveryFor(c.domain, cp)?.feeCents ?? null : undefined;
      const theirs = cp + (fee ?? 0);
      if (theirs >= mp) continue;
      const readAt = lastReadAt(c);
      if (!readAt || now.getTime() - Date.parse(readAt) > FRESH_DAYS * 86_400_000) continue;
      const id = identity(m, c);
      if (id === 'conflict') continue;

      const t = traitsFor(c.domain);
      const r = policy.rules ?? {};
      if (r.excludes?.some((d) => bare(c.domain) === d || bare(c.domain).endsWith('.' + d))) continue;
      if (r.physicalStore && t.physical !== true) continue;
      if (r.auDomain && !bare(c.domain).endsWith('.com.au')) continue;
      if (r.noMembersOnly && t.membersOnly) continue;
      if (r.noMarketplace && (t.marketplace === 'all' || c.marketplace === 1)) continue;

      const caveats: string[] = [];
      if (id === 'unconfirmed') caveats.push('Check it’s the same model: pricewatch couldn’t compare model numbers');
      // Known seller (Amazon's buy box): say who; not known: say it might not be the store.
      if (c.marketplace === 1 && c.seller) caveats.push(`Sold by ${c.seller}, a marketplace seller on ${c.store}`);
      else if (t.marketplace === 'some' && c.marketplace !== 0) caveats.push(r.noMarketplace ? `Only if ${c.store} sells it itself, not a marketplace seller` : `${c.store} may be selling it for a marketplace seller`);
      if (policy.ownMarketplaceExcluded && m.marketplace !== 0) caveats.push(policy.ownMarketplaceExcluded);
      const age = now.getTime() - Date.parse(readAt);
      if (c.browse_only) caveats.push(`${c.store}’s price was seen ${ageText(age)} ago, when you visited`);
      const policyAge = (now.getTime() - Date.parse(policy.checked)) / 86_400_000;
      if (policyAge > POLICY_STALE_DAYS) caveats.push(`The ${policy.store} policy was read ${Math.round(policyAge / 30)} months ago and may have changed`);
      if (withDelivery && fee === null) caveats.push(`${policy.store} counts ${c.store}’s delivery, which pricewatch doesn’t know: add it`);

      const kind = policy.kind as Hint['kind'];
      const pct = kind === 'beat' ? policy.pct! : null;
      const resultCents = pct !== null ? Math.round(theirs * (1 - pct / 100)) : theirs;
      const shown = fee ? `${money(theirs)} with delivery` : money(cp);
      const h: Hint = {
        matcherItemId: m.id, matcherStore: m.store, matcherPriceCents: mp,
        competitorItemId: c.id, competitorStore: c.store, competitorPriceCents: cp, ...(withDelivery && { competitorDeliveryCents: fee }),
        kind, pct, resultCents, identity: id, caveats, competitorReadAt: readAt, competitorBrowseOnly: !!c.browse_only,
        policy: { store: policy.store, source: policy.source, checked: policy.checked, claim: policy.claim ?? null, conditions: policy.conditions ?? [] },
        text: '', competitorText: '',
      };
      h.text = `${c.store} has it for ${shown}: ${policy.store} ${offerPhrase(kind, pct, 'that')}${kind === 'match' || kind === 'may_match' ? '' : `, ${resultPhrase(h)}`}`;
      h.competitorText = `${policy.store} ${offerPhrase(kind, pct, 'this')}: show them ${shown} at ${c.store}${kind === 'match' || kind === 'may_match' ? '' : `, ${resultPhrase(h)}`}`;
      // You already pay less there as a member: nothing to ask for.
      if (m.member_applied && m.price_cents !== null && m.price_cents <= h.resultCents) continue;
      if (!best || h.resultCents < best.resultCents) best = h;
    }
    if (best) out.push(best);
  }
  return out.sort((a, b) => a.resultCents - b.resultCents || a.matcherItemId - b.matcherItemId);
}

/** The hint line for an alert about `itemId`: as the cheaper listing, else as the store that would match. */
export function alertHint(itemId: number, hints: Hint[]): string | null {
  const asCompetitor = hints.find((h) => h.competitorItemId === itemId);
  if (asCompetitor) return `${asCompetitor.competitorText} (a hint, not a promise)`;
  const asMatcher = hints.find((h) => h.matcherItemId === itemId);
  return asMatcher ? `${asMatcher.text} (a hint, not a promise)` : null;
}

/** For the dashboard's policy page. */
export const policiesOut = () => ({
  checked: CHECKED, freshDays: FRESH_DAYS,
  policies: POLICIES.map((p) => ({ ...p, rules: p.rules ?? {}, traits: traitsFor(p.domain) })),
});
