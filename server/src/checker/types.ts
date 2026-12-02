import type { ExtractResult } from '@pricewatch/shared';

export type CheckStatus = 'ok' | 'price_not_found' | 'blocked' | 'timeout' | 'nav_error' | 'not_product';
export type Trigger = 'schedule' | 'retry' | 'manual' | 'added';

export interface CheckOutcome {
  status: CheckStatus;
  httpStatus?: number;
  result?: ExtractResult;
  durationMs: number;
  error?: string;
}

export type CheckFn = (url: string) => Promise<CheckOutcome>;
