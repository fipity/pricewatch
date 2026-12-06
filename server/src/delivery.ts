import { formatCents } from '@pricewatch/shared';

const money = (c: number) => formatCents(c);

/**
 * Standard home delivery, from each store's own delivery page (Round 6, phase
 * 28), in our words, dated and linked like the price-match policies. A rule is
 * per order, applied here to one listing's price alone. Nothing is guessed:
 * fees only shown at checkout, or for a postcode, are "worked out at checkout"
 * or "not known"; pricewatch never opens a cart or enters a postcode on a
 * store's site. Member offers are recorded but not applied (phase 29 turns
 * them on for the programs you join).
 */
export type DeliveryKind =
  | 'free'      // standard delivery is free
  | 'included'  // the price already includes delivery (Costco online)
  | 'flat'      // one fee
  | 'threshold' // free over an order value, else a fee (or a fee it doesn't publish)
  | 'from'      // "from $X": a lowest fee only, never totalled
  | 'checkout'  // the store says fees are worked out at checkout
  | 'unknown';  // no standard fee found on its pages

export interface DeliveryRule {
  domain: string;
  store: string;
  kind: DeliveryKind;
  /** flat / threshold: the fee (null: not published); from: the lowest fee. */
  feeCents?: number | null;
  /** threshold: free when the order is over this (or this or more, with orMore). */
  freeOverCents?: number;
  orMore?: boolean;
  /** The rule is for metro areas (pricewatch doesn't decide whether you are). */
  metro?: boolean;
  /** Click & collect is free, where its pages say so. */
  freeCollect?: boolean;
  /**
   * Member offers: `program` is a members.ts id. Applied for the programs you're
   * in when structured (free, or free over an amount); text-only ones are shown.
   */
  members?: { program: string; text: string; free?: boolean; freeOverCents?: number }[];
  /** Short caveat: bulky items, limited-time fees, other areas. */
  note?: string;
  source: string | null;
  checked: string;
}

export const DELIVERY_CHECKED = '2026-12-06';
const D = (r: Omit<DeliveryRule, 'checked'>): DeliveryRule => ({ checked: DELIVERY_CHECKED, ...r });
const c = (dollars: number) => Math.round(dollars * 100);

export const DELIVERY: DeliveryRule[] = [
  D({ domain: 'officeworks.com.au', store: 'Officeworks', kind: 'threshold', feeCents: c(7.95), freeOverCents: c(65), metro: true,
    note: 'Metro next-day delivery. Regional $9.95, rural $25.95; large items cost more.', members: [{ program: 'onepass', text: 'OnePass: free next-day metro delivery', free: true }],
    source: 'https://www.officeworks.com.au/information/policies/delivery-offer' }),
  D({ domain: 'myer.com.au', store: 'Myer', kind: 'threshold', feeCents: c(9.95), freeOverCents: c(99), orMore: true, freeCollect: true,
    source: 'https://www.myer.com.au/content/payment-and-delivery' }),
  D({ domain: 'davidjones.com', store: 'David Jones', kind: 'threshold', feeCents: c(9.95), freeOverCents: c(100), note: 'Oversized items $29.95.',
    members: [{ program: 'djcard', text: 'David Jones credit card: free standard delivery', free: true }], source: 'https://www.davidjones.com/delivery-choices' }),
  D({ domain: 'target.com.au', store: 'Target', kind: 'threshold', feeCents: c(8), freeOverCents: c(60),
    note: 'A limited-time fee ($9 before); not large items.', source: 'https://www.target.com.au/help/payment-delivery' }),
  D({ domain: 'macpac.com.au', store: 'Macpac', kind: 'threshold', feeCents: c(12), freeOverCents: c(100), orMore: true, note: 'Bulky items $20.',
    source: 'https://www.macpac.com.au/shipping.html' }),
  D({ domain: 'camerahouse.com.au', store: 'Camera House', kind: 'threshold', feeCents: c(9.95), freeOverCents: c(99), note: 'Not large telescopes.',
    source: 'https://www.camerahouse.com.au/shipping' }),
  D({ domain: 'petbarn.com.au', store: 'Petbarn', kind: 'threshold', feeCents: c(6.95), freeOverCents: c(49), orMore: true, metro: true,
    note: 'Metro areas; other areas pay a fee whatever the order. Fresh and frozen food $10.95.', source: 'https://www.petbarn.com.au/delivery-information' }),
  D({ domain: 'teds.com.au', store: "Ted's Cameras", kind: 'flat', feeCents: c(9.95), note: 'Large frames $39.95 each.',
    members: [{ program: 'clubted', text: 'ClubTED: free standard shipping over $500', freeOverCents: c(500) }], source: 'https://www.teds.com.au/pages/shipping-information-returns' }),
  D({ domain: 'priceline.com.au', store: 'Priceline', kind: 'flat', feeCents: c(9.95), freeCollect: true,
    members: [{ program: 'priceline', text: 'Pulse Rewards: free standard delivery over $60', freeOverCents: c(60) }], source: 'https://www.priceline.com.au/delivery' }),
  D({ domain: 'sydneytools.com.au', store: 'Sydney Tools', kind: 'threshold', feeCents: null, freeOverCents: c(99), note: 'Not oversize items; regional areas may pay freight.',
    source: 'https://sydneytools.com.au/p/shipping' }),
  D({ domain: 'supercheapauto.com.au', store: 'Supercheap Auto', kind: 'threshold', feeCents: null, freeOverCents: c(130), freeCollect: true,
    source: 'https://www.supercheapauto.com.au/customer-service/shipping-delivery.html' }),
  D({ domain: 'bcf.com.au', store: 'BCF', kind: 'threshold', feeCents: null, freeOverCents: c(120), freeCollect: true, note: 'Not bulky, dangerous or clearance items, or some remote areas.',
    source: 'https://www.bcf.com.au/popup-pdp-delivery.html' }),
  D({ domain: 'anacondastores.com', store: 'Anaconda', kind: 'threshold', feeCents: null, freeOverCents: c(120),
    source: 'https://help.anacondastores.com/hc/en-au/articles/10466272183823' }),
  D({ domain: 'spotlightstores.com', store: 'Spotlight', kind: 'threshold', feeCents: null, freeOverCents: c(120),
    source: 'https://help.spotlightstores.com/hc/en-au/articles/10779175836559' }),
  D({ domain: 'rebelsport.com.au', store: 'Rebel', kind: 'threshold', feeCents: null, freeOverCents: c(150), freeCollect: true,
    note: 'Free over $150 is on its product pages; its delivery page’s fees didn’t open for pricewatch.', source: 'https://www.rebelsport.com.au/help-centre/shipping-and-delivery' }),
  D({ domain: 'appliancesonline.com.au', store: 'Appliances Online', kind: 'free', note: 'A 2-hour window costs $75 (metro).',
    source: 'https://www.appliancesonline.com.au/article/appliancesonlinedeliveryservice/' }),
  D({ domain: 'costco.com.au', store: 'Costco', kind: 'included', note: '“Price includes delivery” on its product pages.', source: null }),
  D({ domain: 'ikea.com', store: 'IKEA', kind: 'from', feeCents: c(9.99), note: 'Parcel delivery; orders of $15 or more; the price depends on your postcode.',
    members: [{ program: 'ikeafamily', text: 'IKEA Family: parcel delivery $5.99 over $100 in some postcodes' }], source: 'https://www.ikea.com/au/en/customer-service/services/delivery/' }),
  D({ domain: 'jbhifi.com.au', store: 'JB Hi-Fi', kind: 'checkout', note: 'By size and address.',
    source: 'https://www.jbhifi.com.au/pages/help-and-support/what-are-the-delivery-options-for-online-purchases' }),
  D({ domain: 'chemistwarehouse.com.au', store: 'Chemist Warehouse', kind: 'checkout', source: 'https://www.chemistwarehouse.com.au/help-centre/shipping-and-delivery' }),
  D({ domain: 'centrecom.com.au', store: 'Centre Com', kind: 'checkout', note: 'Per item or per kg.', freeCollect: true, source: 'https://www.centrecom.com.au/shipping' }),
  D({ domain: 'bunnings.com.au', store: 'Bunnings', kind: 'checkout', note: 'Free on eligible tool orders over $99.',
    members: [{ program: 'onepass', text: 'OnePass: free delivery on eligible orders' }], source: 'https://www.bunnings.com.au/services/in-store/click-deliver' }),
  D({ domain: 'umart.com.au', store: 'Umart', kind: 'unknown', note: 'Its page gives only local same-day delivery ($10 over $259).', source: 'https://www.umart.com.au/help/when-will-my-order-be-delivered-1044' }),
  D({ domain: 'msy.com.au', store: 'MSY', kind: 'unknown', source: 'https://www.msy.com.au/help/when-will-my-order-be-delivered-563' }),
  D({ domain: 'ple.com.au', store: 'PLE', kind: 'unknown', note: 'Same-day courier from $11.', source: 'https://www.ple.com.au/ShippingGuide' }),
  D({ domain: 'scorptec.com.au', store: 'Scorptec', kind: 'unknown', source: 'https://www.scorptec.com.au/shipping_methods' }),
  D({ domain: 'mwave.com.au', store: 'Mwave', kind: 'unknown', note: 'Free delivery during its sales (December 2026).', source: 'https://www.mwave.com.au/policies/shipping-policy' }),
  D({ domain: 'amazon.com.au', store: 'Amazon AU', kind: 'unknown', note: 'Shown per item on the product page.', source: 'https://www.amazon.com.au/gp/help/customer/display.html?nodeId=201910060' }),
  D({ domain: 'thegoodguys.com.au', store: 'The Good Guys', kind: 'unknown', source: 'https://www.thegoodguys.com.au/help-centre/delivery-collection' }),
  D({ domain: 'kathmandu.com.au', store: 'Kathmandu', kind: 'unknown', members: [{ program: 'kathmandu', text: 'Out There Rewards: its product pages say $5 standard shipping, its help centre free standard delivery; not applied until they agree' }],
    source: 'https://help.kathmandu.com.au/support/solutions/folders/51000025907' }),
  D({ domain: 'autobarn.com.au', store: 'Autobarn', kind: 'unknown', source: 'https://autobarn.com.au/ab/pages/shipping' }),
  D({ domain: 'repco.com.au', store: 'Repco', kind: 'unknown', freeCollect: true, note: 'Shown per item on the product page once you choose a store.', source: null }),
];

export const deliveryRule = (domain: string): DeliveryRule | undefined =>
  DELIVERY.find((r) => domain === r.domain || domain.endsWith(`.${r.domain}`));

export interface DeliveryQuote {
  /** The fee for this item on its own: 0 free, a fee, or null when it can't be worked out. */
  feeCents: number | null;
  /** Price plus fee, only when both are known. */
  totalCents: number | null;
  /** "+$9.95 delivery (free on orders over $99)", "Free delivery", "Delivery worked out at checkout". */
  text: string;
  kind: DeliveryKind;
}

/**
 * Standard delivery for one item at this price (null price: the rule's text
 * without a total). `memberships`: your programs (members.ts); a structured
 * member offer you qualify for replaces the standard fee.
 */
export function deliveryFor(domain: string, priceCents: number | null, memberships: Set<string> = new Set()): DeliveryQuote | null {
  const r = deliveryRule(domain);
  if (!r) return null;
  const offer = r.members?.find((m) => memberships.has(m.program) && (m.free || (m.freeOverCents !== undefined && priceCents !== null && priceCents > m.freeOverCents)));
  if (offer) return { feeCents: 0, totalCents: priceCents, text: `Free delivery (${offer.text.split(':')[0]})`, kind: r.kind };
  const over = r.freeOverCents !== undefined ? `free on orders ${r.orMore ? `of ${money(r.freeOverCents)} or more` : `over ${money(r.freeOverCents)}`}` : '';
  let feeCents: number | null = null;
  let text: string;
  switch (r.kind) {
    case 'free': feeCents = 0; text = 'Free delivery'; break;
    case 'included': feeCents = 0; text = 'Price includes delivery'; break;
    case 'flat': feeCents = r.feeCents ?? null; text = feeCents !== null ? `+${money(feeCents)} delivery` : 'Delivery not known'; break;
    case 'threshold': {
      const qualifies = priceCents !== null && (r.orMore ? priceCents >= r.freeOverCents! : priceCents > r.freeOverCents!);
      const paren = [r.metro ? 'metro' : null, over].filter(Boolean).join('; ');
      if (qualifies) { feeCents = 0; text = `Free delivery (${paren})`; }
      else if (r.feeCents != null) { feeCents = r.feeCents; text = `+${money(r.feeCents)} delivery (${paren})`; }
      else text = `Delivery fee not published (${over})`;
      break;
    }
    case 'from': text = `Delivery from ${money(r.feeCents!)}`; break;
    case 'checkout': text = 'Delivery worked out at checkout'; break;
    default: text = 'Delivery not known';
  }
  return { feeCents, totalCents: feeCents !== null && priceCents !== null ? priceCents + feeCents : null, text, kind: r.kind };
}
