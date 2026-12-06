// Shapes returned by the pricewatch server API.
export type Stock = 'in_stock' | 'out_of_stock' | 'unknown';

export interface ItemSettings { alertAnyDrop: boolean; dropThresholdPct: number; customThreshold: boolean; alertBackInStock: boolean; targetPriceCents: number | null }

export interface Item {
  /** Wrong-product warning: this listing's barcode or model number disagrees with the rest of its product. */
  identity?: { flagged: boolean; reason: string | null; with: number[]; ok: boolean };
  id: number; groupId: number; url: string; store: string; domain: string; title: string; imageUrl: string | null;
  currency: string; gtin: string | null; mpn: string | null; sku: string | null; brand: string | null;
  settings: ItemSettings;
  priceCents: number | null; wasPriceCents: number | null; stock: Stock;
  lastStatus: string | null; lastError: string | null; lastCheckedAt: string | null; lastOkAt: string | null;
  nextCheckAt: string; failStreak: number; paused: boolean; createdAt: string;
  /** No server checks: the price updates when you visit the page (stores that block the server). */
  browseOnly: boolean;
  /** The last time the extension read the page while you were on it. */
  lastSeenAt: string | null;
  /** Sold by a marketplace seller (true), by the store (false), or not known (null). */
  marketplace?: boolean | null;
  /** The buy box, where the page says (Amazon AU): who sells it, who ships it when someone else, the page's availability line. */
  seller?: string | null; shipsFrom?: string | null; availability?: string | null;
  /** Your home store for this chain (set on the dashboard) and its stock there at the last check (null: not read yet). */
  homeStore?: { name: string; stock: 'in_stock' | 'out_of_stock' | 'unknown' | null; note: string | null } | null;
  /** Set when the price shown is your member price there: the program, and the price everyone pays. */
  member?: { program: string | null; publicPriceCents: number | null } | null;
  /** What's in the pack ("13 kg"), at stores whose titles say: for prices per kg, L or each. */
  size?: Size | null;
  /** Standard delivery for this item on its own, from the store's delivery page (null: store not in the table). */
  delivery?: { feeCents: number | null; totalCents: number | null; text: string; kind: string; freeCollect: boolean } | null;
  /** "I bought this": the latest purchase and its returns window, from the store's own pages. */
  purchase?: Purchase | null;
  /** Sale-pattern stats, when requested with ?stats=1 (and on history series). */
  stats?: ItemStats;
  /** [time, cents | null (out of stock)] when requested with ?spark= */
  spark?: [string, number | null][];
}

export interface Purchase {
  id: number; priceCents: number; boughtOn: string;
  kind: 'days' | 'no_limit' | 'none' | 'not_found' | 'seller'; until: string | null; watchUntil: string | null;
  /** "returns until 2 Jan" */ short: string;
  /** "Officeworks takes change-of-mind returns for 30 days (until 2 Jan): …" */ line: string;
  guarantee: { text: string; requires: string; claim: string; until: string } | null;
  note: string | null; source: string | null; checked: string | null;
  returnsOpen: boolean; watching: boolean;
}

export interface Group {
  /** How many of its listings may be a different item. */
  flagged?: number;
  id: number; name: string; gtin: string | null; mpn: string | null; items: Item[]; cheapestItemId: number | null; lastFind?: LastFind | null;
  /** Price-match hints between this product's listings, best first. */
  priceMatch?: PriceMatchHint[];
  /** Searched again automatically every FIND_EVERY_DAYS (false: opted out). */
  autoFind?: boolean;
  /** Due from then (the next night after it); null when off. */
  autoFindAt?: string | null;
}

// ---- price-match hints (GET /api/groups, GET /api/price-match) ----
export type PolicyKind = 'beat' | 'beat_unstated' | 'match' | 'may_match' | 'none' | 'unknown';
export interface PriceMatchHint {
  matcherItemId: number; matcherStore: string; matcherPriceCents: number;
  competitorItemId: number; competitorStore: string; competitorPriceCents: number;
  kind: 'beat' | 'beat_unstated' | 'match' | 'may_match'; pct: number | null;
  /** What you'd pay at the matcher. */
  resultCents: number;
  identity: 'confirmed' | 'unconfirmed';
  caveats: string[];
  competitorReadAt: string; competitorBrowseOnly: boolean;
  policy: { store: string; source: string | null; checked: string; claim: string | null; conditions: string[] };
  /** On the matcher's listing. */
  text: string;
  /** On the cheaper listing. */
  competitorText: string;
}
export interface Policy {
  domain: string; store: string; kind: PolicyKind; pct?: number; source: string | null; checked: string; pageDated?: string;
  summary: string; claim?: string; conditions?: string[];
  rules: { physicalStore?: boolean; noMarketplace?: boolean; noMembersOnly?: boolean; excludes?: string[] };
  excludedBrands?: string[]; ownMarketplaceExcluded?: string;
}
export interface DeliveryRule {
  domain: string; store: string; kind: 'free' | 'included' | 'flat' | 'threshold' | 'from' | 'checkout' | 'unknown';
  feeCents?: number | null; freeOverCents?: number; orMore?: boolean; metro?: boolean; freeCollect?: boolean;
  members?: { program: string; text: string }[]; note?: string; source: string | null; checked: string;
}
export interface Policies { checked: string; freshDays: number; policies: Policy[]; afterPurchase?: AfterPurchasePolicies; delivery?: { checked: string; rules: DeliveryRule[] } }
/** After you buy (aftersales.ts): change-of-mind returns and post-purchase price guarantees. */
export interface AfterPolicy {
  domain: string; store: string; source: string; checked: string; pageDated?: string;
  changeOfMind: { kind: 'days' | 'no_limit' | 'none' | 'not_found'; days?: number; fromDelivery?: boolean; conditions: string[]; refundsLesser?: boolean; marketplaceToSeller?: boolean; note?: string;
    extensions?: { from: string; to: string; days?: number; until?: string; yearly?: boolean; label: string }[]; brandDays?: { brand: string; days: number }[] };
  priceGuarantee?: { days: number; text: string; requires: string; claim: string };
}
export interface AfterPurchasePolicies { policies: AfterPolicy[]; noLimitWatchDays: number; notFoundWatchDays: number }

// ---- find at other stores ----
export type FindStatus = 'queued' | 'running' | 'done' | 'cancelled';
/** A product's latest find: `found` = other stores with listings that aren't tracked yet. */
export interface LastFind { id: number; status: FindStatus; createdAt: string; finishedAt: string | null; found: number; auto?: boolean }
export interface StoreChoice { id: string; name: string; inGroup: boolean; checked: boolean; loads: number }
/** For estimating a find's time on the dashboard (the server's estimateSeconds). */
export interface FindTiming { loadSeconds: number; gapSeconds: number; concurrency: number }
export interface StoreSection { id: string; label: string; stores: StoreChoice[]; /** Ticked by default only for products already listed at one of its stores (or `alsoFor`'s). */ optIn: boolean; alsoFor: string[] }
export interface FindStore { id: string; store: string; status: 'pending' | 'searching' | 'done' | 'not_found' | 'failed'; queryKind: 'mpn' | 'gtin' | 'title' | null; query: string | null; searches: number; opened: number; error: string | null }
export interface FindResult {
  id: number; storeId: string; store: string; url: string; title: string; priceCents: number | null; wasPriceCents: number | null;
  stock: Stock; currency: string; imageUrl: string | null; gtin: string | null; mpn: string | null; brand: string | null;
  match: 'strong' | 'possible'; reason: 'gtin' | 'mpn' | 'title'; score: number; flags: ('price_far' | 'variant' | 'not_new' | 'unconfirmed')[];
  /** Already tracked (this product or another). */
  trackedItemId: number | null; trackedHere: boolean;
  /** What's in the pack, where the store's titles say. */
  size?: Size | null;
  /** Its barcode or model number disagrees with the product's listings. */
  conflict?: string | null;
}
export interface Find {
  id: number; groupId: number; groupName: string; status: FindStatus; auto?: boolean; createdAt: string; startedAt: string | null; finishedAt: string | null;
  progress: { done: number; total: number }; etaSeconds: number | null; stores: FindStore[]; results: FindResult[];
}

export interface Suggestion { groupId: number; reason: 'gtin' | 'mpn' | 'title'; score: number; group: Group; /** Adding it there would flag it: "WH-1000XM5 here, WH-1000XM6 on the others". */ conflict?: string | null }

export interface HistoryPoint { t: string; priceCents: number | null; wasPriceCents: number | null; stock: Stock; source: string }
export interface WindowStats { days: number | 'all'; complete: boolean; lowCents: number | null; highCents: number | null; typicalCents: number | null; lowAt: string | null }
export interface ItemStats {
  since: string | null; trackedDays: number; currentCents: number | null; currentSince: string | null; daysAtCurrent: number;
  lastThisLowAt: string | null; windows: WindowStats[];
  /** e.g. "Lowest in 90 days"; null when nothing notable. */
  note: string | null;
  /** e.g. "Low (30 d) $80 · typical $100 · this price 28 days". */
  summary: string | null;
  /** From the listing's own past years; null until its history can back one. */
  season?: Season | null;
}
export interface Season {
  kind: 'repeat' | 'last_year'; when: string; bucket: number; event: { id: string; name: string } | null; years: number[]; pct: number;
  next: { start: string; end: string; estimated: boolean };
  /** "Usually cheaper in late November (Black Friday): dropped then in 2024 and 2025, by about 18%" */
  text: string;
}
export interface Series { itemId: number; store: string; title: string; url: string; points: HistoryPoint[]; stats: ItemStats; /** May be a different item from the rest of its product. */ flagged?: boolean }
export interface GroupHistory { groupId: number; name: string; days: number | 'all'; series: Series[] }

export type Range = 30 | 60 | 120 | 'all';

export interface AlertEntry { id: number; itemId: number | null; kind: string; priority: string; title: string; message: string; url: string | null; sentAt: string; delivered: boolean; error: string | null }

/** POST /api/extract: what the server read from a page. */
export interface ExtractResponse {
  url: string;
  status: 'ok' | 'price_not_found' | 'blocked' | 'timeout' | 'nav_error' | 'not_product';
  httpStatus: number | null;
  /** A store known to block the server: track it from the extension instead. */
  browseOnly?: boolean;
  error: string | null;
  /** Already tracked at this URL. */
  existing: Item | null;
  store: string | null;
  product: {
    title?: string; priceCents?: number; wasPriceCents?: number; currency?: string; stock: Stock;
    imageUrl?: string; canonicalUrl?: string; gtin?: string; mpn?: string; brand?: string; sku?: string; memberPriceCents?: number;
  } | null;
}

// ---- server health and backups (GET /api/status) ----
export interface Health { unwell: boolean; since: string | null; reasons: ('stale' | 'chromium' | 'failing')[]; details: string[]; checkedAt: string | null }
export interface BackupStatus {
  enabled: boolean; keep: number;
  last: { at: string; file: string; bytes: number } | null;
  error: { at: string; error: string } | null;
  nextAt: string | null;
}
export interface ServerStatus {
  ok: boolean; version: string; items: number;
  config?: { checkIntervalHours: number; defaultDropThreshold: number; findEveryDays?: number };
  health?: Health | null; backup?: BackupStatus | null;
}

/** A tracked listing, for recognising its page as you browse. */
export interface Watched { id: number; url: string; domain: string; store?: string; browseOnly: boolean; lastSeenAt: string | null }
export interface ObserveResult { recorded: boolean; skipped?: 'recent' | 'paused' | 'no_price' | 'gone' | 'different_product'; changed?: boolean; alerts?: string[]; item: Item }

// ---- weekly summary (GET /api/summary) ----
export interface SummaryEntry {
  itemId: number; groupId: number; name: string; store: string; url: string; priceCents: number | null;
  fromCents?: number; pct?: number; note?: string | null; error?: string | null; lastOkAt?: string | null; failStreak?: number;
  season?: string; startsIn?: number; startsOn?: string;
  /** Check these: the listing's own title, and why it may be a different item. */
  title?: string; reason?: string;
  /** Since you bought. */
  paidCents?: number; boughtOn?: string; returns?: string; endsSoon?: boolean;
}
export interface SummaryFind { findId: number; groupId: number; name: string; stores: number; cheapestCents: number | null; cheapestStore: string | null; auto: boolean; finishedAt: string }
export interface WeekSummary {
  from: string; to: string; days: number;
  drops: SummaryEntry[]; lows: SummaryEntry[]; backInStock: SummaryEntry[]; failing: SummaryEntry[]; finds: SummaryFind[]; soon?: SummaryEntry[]; check?: SummaryEntry[]; bought?: SummaryEntry[];
  health: { ok: boolean; lines: string[] }; empty: boolean;
}
export interface SummarySchedule { on: boolean; day: string; time: string; timeZone: string; nextAt: string | null }

/** Your location, kept only on your server (delivery costs, home stores). */
export interface UserLocation { postcode: string; suburb: string; state: string }

/** GET /api/home-stores */
export interface HomeStoreChain { id: string; name: string; choice: string | null; stores: { id: string; name: string; state: string }[] }
export interface HomeStores { state: string | null; checked: string; chains: HomeStoreChain[] }

/** GET /api/settings/memberships */
export interface MemberProgram { id: string; name: string; memberPrices: boolean; note: string | null; member: boolean }


/** A pack's contents: grams, millilitres or items (shared/units.ts). */
export interface Size { kind: 'weight' | 'volume' | 'count'; amount: number; text: string }

/** GET /api/sales: sale-week checking. Dates are local YYYY-MM-DD. */
export interface SalesInfo {
  /** False when the server runs with SALES=off. */
  calendar: boolean;
  checking: { enabled: boolean; hours: number };
  usualHours: number;
  on: { id: string; name: string; start: string; end: string; stores: { store: string; end: string }[]; listings: number }[];
  next: { id: string; name: string; start: string; end: string };
}

/** After-sale reports (server/src/salereport.ts). Dates are local YYYY-MM-DD. */
export type SaleVerdict = 'new_low' | 'matched_low' | 'dropped' | 'no_change' | 'went_up' | 'added';
export interface SaleReportLine {
  itemId: number; groupId: number; name: string; store: string; beforeCents: number | null; lowCents: number; lowOn: string;
  priorLowCents: number | null; nowCents: number | null; verdict: SaleVerdict; cheaperNow: boolean; member: boolean; stillOnUntil: string | null;
}
export interface SaleReportHead { key: string; id: string; name: string; year: number; start: string; end: string; builtAt: string; counts: Record<SaleVerdict, number> }
export interface SaleReport extends SaleReportHead { lines: SaleReportLine[] }
