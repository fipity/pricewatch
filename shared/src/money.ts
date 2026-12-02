/**
 * Parse a displayed price into integer cents.
 * Handles "$1,299.00", "1299", "AU$15.99", "15.99 AUD", "$15.\n99" (split spans),
 * and "1.299,00"-style only when unambiguous. Returns undefined when no price.
 */
export function parsePriceCents(input: unknown): number | undefined {
  if (typeof input === 'number') return Number.isFinite(input) && input >= 0 ? Math.round(input * 100) : undefined;
  if (typeof input !== 'string') return undefined;
  // Join split dollar/cent spans: "$15 . 99" → "$15.99"
  const text = input.replace(/ /g, ' ').replace(/(\d)\s*\.\s*(\d{2})(?!\d)/g, '$1.$2');
  const m = text.match(/(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/);
  if (!m) return undefined;
  const whole = Number(m[1]!.replace(/,/g, ''));
  const frac = m[2] ? Number(m[2].padEnd(2, '0')) : 0;
  if (!Number.isFinite(whole)) return undefined;
  return whole * 100 + frac;
}

/** Find the first "$12.34"-style amount in free text (requires a $ sign). */
export function findDollarAmount(text: string): number | undefined {
  const m = text.replace(/ /g, ' ').match(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\s*\.\s*(\d{2}))?/);
  if (!m) return undefined;
  return parsePriceCents(m[1] + (m[2] ? '.' + m[2] : ''));
}

export function formatCents(cents: number, currency = 'AUD'): string {
  const s = (cents / 100).toLocaleString('en-AU', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
  return currency === 'AUD' ? `$${s}` : `${currency} ${s}`;
}
