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
  /**
   * Sold by a marketplace seller, not the store itself (only where the page says
   * so, e.g. Bunnings Marketplace). Store price-match policies leave these out.
   */
  marketplace?: boolean;
  /** Who sells it, as the page names them ("Amazon AU", "Prismtek"), where the page says. */
  seller?: string;
  /** Who ships it, when the page names someone other than the seller ("Amazon"). */
  shipsFrom?: string;
  /** The page's own availability line, short ("Only 3 left in stock", "Currently unavailable"). */
  availability?: string;
  /**
   * Stock at the store the page treats as yours (a home store pricewatch set,
   * Round 6), with a short note ("Order today to collect in-store Tomorrow").
   * Never replaces `stock`, the online stock. Pages also show this for a store
   * the site guessed, so the server keeps it only where you chose a store.
   */
  storeStock?: StoreStock;
  /**
   * The store's member price (Round 6: Kathmandu, Macpac, Rebel, Anaconda…),
   * only when the page pairs it with the regular price that is `priceCents`.
   * `priceCents` stays the price everyone pays; the server decides whose price
   * counts, from the programs you're in.
   */
  memberPriceCents?: number;
}

export interface StoreStock { stock: Stock; note?: string }

export type Field = Exclude<keyof ProductData, 'stock'> | 'stock';

/**
 * Partial result from one strategy; `stock` may be missing when it saw nothing.
 * `isProduct: false` (site extractors only) means "this URL is definitely not a
 * product page", e.g. a category listing, so no other strategy gets to guess.
 */
export type Partial_ = Partial<ProductData> & {
  isProduct?: boolean;
  /**
   * Fields the site extractor read and found absent on purpose (Amazon with no
   * featured offer has no price): later strategies don't fill them in.
   */
  settled?: Field[];
  /**
   * Fields the heuristic reader must not guess on this store (structured data
   * still fills them): an out-of-stock page with no price mustn't take a
   * carousel's.
   */
  noGuess?: Field[];
  /**
   * Member/regular price pairs seen on the page (site extractors). The first
   * whose regular price is the price finally read, with a lower member price,
   * becomes `memberPriceCents`: another size's or a carousel's pair doesn't count.
   */
  memberOffers?: { memberCents: number; regularCents: number }[];
};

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
  /**
   * True when the URL has the shape of one of this store's product pages. Used to
   * keep search results to products (no categories, brands or services).
   */
  isProductUrl?(url: URL): boolean;
  /** How to search this store; absent when its search can't be read reliably. */
  search?: StoreSearch;
}

/** One product on a store's search results page. */
export interface SearchResult {
  url: string;
  title: string;
  /** The price shown in the results, when there is one. */
  priceCents?: number;
  /** Model number, when the results show it (or the search opened the product page). */
  mpn?: string;
  gtin?: string;
}

export interface StoreSearch {
  /** The search page for a query. */
  url(query: string): string;
  /** True when searching for a barcode (GTIN) finds the product. Only set after a live check. */
  gtin?: boolean;
  /** Results in page order (filtered and de-duplicated by `search`). */
  results(doc: Document, page: URL): SearchResult[];
  /** Selector for the result cards, when there is one (tools trim fixtures to it). */
  cardSelector?: string;
}

export interface SearchOutcome {
  ok: boolean;
  /** `not_searchable`: no search for this store; `no_results`: nothing usable on the page. */
  error?: 'not_searchable' | 'no_results';
  extractor: string;
  store: string;
  /** The search went straight to a product page: that product is the only result. */
  landedOnProduct: boolean;
  results: SearchResult[];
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
