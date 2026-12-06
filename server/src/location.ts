import type { DB } from './db.ts';

/**
 * Where you are, for delivery quotes and choosing home stores (Round 6). Private:
 * kept only in this server's database (and its backups). Never logged, never in
 * alerts (ntfy has no auth), never sent to a store unless a later phase asks.
 */
export interface Location { postcode: string; suburb: string; state: State }
export type State = 'NSW' | 'ACT' | 'VIC' | 'QLD' | 'SA' | 'WA' | 'TAS' | 'NT';

const KEY = 'location';

/** Australia Post's postcode ranges. Null for a number no state uses. */
export function stateOf(postcode: string): State | null {
  const n = Number(postcode);
  if (!/^\d{4}$/.test(postcode)) return null;
  const r = (a: number, b: number) => n >= a && n <= b;
  if (r(200, 299) || r(2600, 2618) || r(2900, 2920)) return 'ACT';
  if (r(1000, 2599) || r(2619, 2899) || r(2921, 2999)) return 'NSW';
  if (r(3000, 3999) || r(8000, 8999)) return 'VIC';
  if (r(4000, 4999) || r(9000, 9999)) return 'QLD';
  if (r(5000, 5999)) return 'SA';
  if (r(6000, 6999)) return 'WA';
  if (r(7000, 7999)) return 'TAS';
  if (r(800, 999)) return 'NT';
  return null;
}

export function getLocation(db: DB): Location | null {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY) as { value: string } | undefined;
  if (!r) return null;
  try { return JSON.parse(r.value) as Location; } catch { return null; }
}

export function setLocation(db: DB, loc: Location | null) {
  if (!loc) { db.prepare('DELETE FROM settings WHERE key = ?').run(KEY); return; }
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify(loc));
}
