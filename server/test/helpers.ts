import { loadConfig, type Config } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { Repo, type NewItem } from '../src/repo.ts';
import type { CheckOutcome } from '../src/checker/types.ts';
import type { ExtractResult, ProductData } from '@pricewatch/shared';

export const API_KEY = 'test-key-0123456789abcdef';

export function testConfig(over: Record<string, string> = {}): Config {
  return loadConfig({ API_KEY, DB_PATH: ':memory:', CHECK_JITTER_MINUTES: '0', SALES: 'off', ...over });
}

export function testRepo() { return new Repo(openDb(':memory:')); }

export const newItem = (over: Partial<NewItem> = {}): NewItem => ({
  url: 'https://www.jbhifi.com.au/products/thing', store: 'JB Hi-Fi', domain: 'jbhifi.com.au', title: 'Thing', ...over,
});

export function ok(product: Partial<ProductData>): CheckOutcome {
  const result: ExtractResult = { ok: true, extractor: 'test', store: 'Test', product: { stock: 'in_stock', ...product }, sources: {}, version: '1' };
  return { status: 'ok', httpStatus: 200, result, durationMs: 1000 };
}

export const fail = (status: CheckOutcome['status'], error = status): CheckOutcome => ({ status, durationMs: 500, error });

export const silentLog = { info() {}, error() {}, warn() {}, debug() {}, trace() {}, fatal() {}, child() { return silentLog; }, level: 'silent', silent() {} } as any;
