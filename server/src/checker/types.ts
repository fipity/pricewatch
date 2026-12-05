import type { ExtractResult, SearchOutcome } from '@pricewatch/shared';

export type CheckStatus = 'ok' | 'price_not_found' | 'blocked' | 'timeout' | 'nav_error' | 'not_product';
/** 'browse': read by the extension while you were on the page (no server check). */
export type Trigger = 'schedule' | 'retry' | 'manual' | 'added' | 'browse';

export interface CheckOutcome {
  status: CheckStatus;
  httpStatus?: number;
  result?: ExtractResult;
  durationMs: number;
  error?: string;
}

export type CheckFn = (url: string) => Promise<CheckOutcome>;

/** A store search page loaded on the server. */
export interface SearchCheck {
  status: 'ok' | 'blocked' | 'timeout' | 'nav_error';
  httpStatus?: number;
  /** What the store's results reader found (absent when the page didn't load). */
  outcome?: SearchOutcome;
  /** When the search jumped straight to a product page: the full extraction of it. */
  landed?: ExtractResult;
  durationMs: number;
  error?: string;
}

export type SearchFn = (url: string) => Promise<SearchCheck>;
