export type Stock = 'in_stock' | 'out_of_stock' | 'unknown';

/** Everything an extractor can learn about a product page. Prices are integer cents. */
export interface ProductData {
  title?: string;
  priceCents?: number;
  /** The "was" / strike-through / RRP price, only when the page shows one. */
  wasPriceCents?: number;
  currency?: string;
  stock: Stock;
  imageUrl?: string;
  canonicalUrl?: string;
  gtin?: string;
  mpn?: string;
  brand?: string;
  sku?: string;
}

export type Field = Exclude<keyof ProductData, 'stock'> | 'stock';

/**
 * Partial result from one strategy; `stock` may be missing when it saw nothing.
 * `isProduct: false` (site extractors only) means "this URL is definitely not a
 * product page", e.g. a category listing, so no other strategy gets to guess.
 */
export type Partial_ = Partial<ProductData> & { isProduct?: boolean };

export interface Extractor {
  /** Stable id, e.g. "jbhifi". */
  id: string;
  /** Store name shown in the UI and alerts, e.g. "JB Hi-Fi". */
  store: string;
  matches(url: URL): boolean;
  /**
   * Read what you can from the page. Return null when unsure (the generic
   * strategies then decide), or `{ isProduct: false }` when the URL is known not
   * to be a product page.
   */
  extract(doc: Document, url: URL): Partial_ | null;
}

export type ExtractError = 'not_product' | 'price_not_found';

export interface ExtractResult {
  ok: boolean;
  error?: ExtractError;
  /** Extractor id that matched the URL, or "generic". */
  extractor: string;
  store: string;
  product: ProductData;
  /** Which strategy supplied each field, for debugging: "site", "jsonld", "microdata", "meta", "heuristic". */
  sources: Partial<Record<Field, string>>;
  version: string;
}
