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
  /** [time, cents | null (out of stock)] when requested with ?spark= */
  spark?: [string, number | null][];
}

export interface Group { id: number; name: string; gtin: string | null; mpn: string | null; items: Item[]; cheapestItemId: number | null }

export interface Suggestion { groupId: number; reason: 'gtin' | 'mpn' | 'title'; score: number; group: Group }

export interface HistoryPoint { t: string; priceCents: number | null; wasPriceCents: number | null; stock: Stock; source: string }
export interface Series { itemId: number; store: string; title: string; url: string; points: HistoryPoint[] }
export interface GroupHistory { groupId: number; name: string; days: number | 'all'; series: Series[] }

export type Range = 30 | 60 | 120 | 'all';
