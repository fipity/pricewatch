import type { Stock } from './types.ts';

export function money(cents: number | null | undefined, currency = 'AUD'): string {
  if (cents === null || cents === undefined) return '–';
  const s = (cents / 100).toLocaleString('en-AU', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
  return currency === 'AUD' ? `$${s}` : `${currency} ${s}`;
}

export const STOCK_LABEL: Record<Stock, string> = { in_stock: 'In stock', out_of_stock: 'Out of stock', unknown: 'Stock unknown' };

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'never';
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 0) return 'soon';
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

export const STATUS_LABEL: Record<string, string> = {
  ok: 'OK', price_not_found: 'Price not found', blocked: 'Blocked by the site', timeout: 'Timed out',
  nav_error: "Page didn't load", not_product: 'Not a product page',
};

export const dateLabel = (d: Date) => d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
export const dateLong = (d: Date) => d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
