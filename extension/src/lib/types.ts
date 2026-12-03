// Shapes returned by the pricewatch server API.
export type Stock = 'in_stock' | 'out_of_stock' | 'unknown';

export interface ItemSettings { alertAnyDrop: boolean; dropThresholdPct: number; customThreshold: boolean; alertBackInStock: boolean; targetPriceCents: number | null }

export interface Item {
  id: number; groupId: number; url: string; store: string; domain: string; title: string; imageUrl: string | null;
  currency: string; gtin: string | null; mpn: string | null; sku: string | null; brand: string | null;
  settings: ItemSettings;
  priceCents: number | null; wasPriceCents: number | null; stock: Stock;
  lastStatus: string | null; lastError: string | null; lastCheckedAt: string | null; lastOkAt: string | null;
  nextCheckAt: string; failStreak: number; paused: boolean; createdAt: string;
  /** Sale-pattern stats, when requested with ?stats=1 (and on history series). */
  stats?: ItemStats;
  /** [time, cents | null (out of stock)] when requested with ?spark= */
  spark?: [string, number | null][];
}

export interface Group { id: number; name: string; gtin: string | null; mpn: string | null; items: Item[]; cheapestItemId: number | null }

export interface Suggestion { groupId: number; reason: 'gtin' | 'mpn' | 'title'; score: number; group: Group }

export interface HistoryPoint { t: string; priceCents: number | null; wasPriceCents: number | null; stock: Stock; source: string }
export interface WindowStats { days: number | 'all'; complete: boolean; lowCents: number | null; highCents: number | null; typicalCents: number | null; lowAt: string | null }
export interface ItemStats {
  since: string | null; trackedDays: number; currentCents: number | null; currentSince: string | null; daysAtCurrent: number;
  lastThisLowAt: string | null; windows: WindowStats[];
  /** e.g. "Lowest in 90 days"; null when nothing notable. */
  note: string | null;
  /** e.g. "Low (30 d) $80 · typical $100 · this price 28 days". */
  summary: string | null;
}
export interface Series { itemId: number; store: string; title: string; url: string; points: HistoryPoint[]; stats: ItemStats }
export interface GroupHistory { groupId: number; name: string; days: number | 'all'; series: Series[] }

export type Range = 30 | 60 | 120 | 'all';

export interface AlertEntry { id: number; itemId: number | null; kind: string; priority: string; title: string; message: string; url: string | null; sentAt: string; delivered: boolean; error: string | null }

/** POST /api/extract: what the server read from a page. */
export interface ExtractResponse {
  url: string;
  status: 'ok' | 'price_not_found' | 'blocked' | 'timeout' | 'nav_error' | 'not_product';
  httpStatus: number | null;
  error: string | null;
  /** Already tracked at this URL. */
  existing: Item | null;
  store: string | null;
  product: {
    title?: string; priceCents?: number; wasPriceCents?: number; currency?: string; stock: Stock;
    imageUrl?: string; canonicalUrl?: string; gtin?: string; mpn?: string; brand?: string; sku?: string;
  } | null;
}
