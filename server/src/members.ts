import type { DB } from './db.ts';
import { tx } from './db.ts';

/**
 * Member programs (Round 6, phase 29). Where you're a member, the store's
 * member price is your price there: drops, targets, cheapest, stats and the
 * weekly summary use it. The price everyone pays is kept beside it
 * (public_price_cents), for price-match hints (policies exclude member prices).
 * Which programs you're in stays in this server's settings only.
 */
export interface Program {
  id: string;
  name: string;
  /** The store whose prices it changes (none: a delivery-only program). */
  domains: string[];
  /** Readers find member prices on its product pages. */
  memberPrices: boolean;
  /** What to say in Settings. */
  note?: string;
}

export const PROGRAMS: Program[] = [
  { id: 'kathmandu', name: 'Kathmandu Out There Rewards', domains: ['kathmandu.com.au'], memberPrices: true },
  { id: 'macpac', name: 'Macpac membership', domains: ['macpac.com.au'], memberPrices: true },
  { id: 'anaconda', name: 'Anaconda Adventure Club', domains: ['anacondastores.com'], memberPrices: true },
  { id: 'rebel', name: 'rebel Active', domains: ['rebelsport.com.au'], memberPrices: true },
  { id: 'bcf', name: 'Club BCF', domains: ['bcf.com.au'], memberPrices: true },
  { id: 'supercheap', name: 'Supercheap Auto Club', domains: ['supercheapauto.com.au'], memberPrices: true, note: 'Read like Rebel and BCF (same platform); no member price seen on its pages yet.' },
  { id: 'spotlight', name: 'Spotlight VIP Club', domains: ['spotlightstores.com'], memberPrices: true },
  { id: 'petbarn', name: 'Petbarn Friends for Life', domains: ['petbarn.com.au'], memberPrices: true },
  { id: 'priceline', name: 'Priceline Pulse Rewards', domains: ['priceline.com.au'], memberPrices: false, note: 'No member prices on its product pages: free standard delivery over $60.' },
  { id: 'repco', name: 'Repco Rewards', domains: ['repco.com.au'], memberPrices: false, note: 'No member prices on its product pages.' },
  { id: 'onepass', name: 'OnePass', domains: [], memberPrices: false, note: 'Free delivery at Officeworks and Bunnings.' },
  { id: 'clubted', name: 'ClubTED', domains: [], memberPrices: false, note: 'Free standard shipping over $500 at Ted’s.' },
  { id: 'djcard', name: 'David Jones credit card', domains: [], memberPrices: false, note: 'Free standard delivery at David Jones.' },
];

const KEY = 'memberships';

export function getMemberships(db: DB): Set<string> {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY) as { value: string } | undefined;
  try { return new Set(r ? (JSON.parse(r.value) as string[]) : []); } catch { return new Set(); }
}

const bare = (d: string) => d.replace(/^www\./, '');
const ofDomain = (p: Program, domain: string) => p.domains.some((d) => bare(domain) === d || bare(domain).endsWith(`.${d}`));

/** The program whose member prices count at this store, if you're in it. */
export function memberProgramFor(memberships: Set<string>, domain: string): Program | undefined {
  return PROGRAMS.find((p) => p.memberPrices && memberships.has(p.id) && ofDomain(p, domain));
}

/** Your price from the two a page shows. */
export const effectivePrice = (publicCents: number | null, memberCents: number | null, member: boolean) =>
  member && memberCents !== null ? memberCents : publicCents;

/**
 * Save the programs you're in. Listings at stores whose program changed get
 * their price, and their history, recomputed from the two prices kept, and the
 * alert reference moves with it: joining isn't a price drop, leaving isn't a rise.
 */
export function setMemberships(db: DB, ids: string[]): Set<string> {
  const known = new Set(PROGRAMS.map((p) => p.id));
  const next = new Set(ids.filter((id) => known.has(id)));
  return tx(db, () => {
    const before = getMemberships(db);
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify([...next]));
    const changed = PROGRAMS.filter((p) => p.memberPrices && before.has(p.id) !== next.has(p.id));
    for (const p of changed) {
      const member = next.has(p.id) ? 1 : 0;
      for (const d of p.domains) {
        const like = `%.${d}`;
        db.prepare(`UPDATE price_history SET price_cents = CASE WHEN ? = 1 AND member_price_cents IS NOT NULL THEN member_price_cents ELSE public_price_cents END
          WHERE public_price_cents IS NOT NULL AND item_id IN (SELECT id FROM items WHERE domain = ? OR domain LIKE ?)`).run(member, d, like);
        db.prepare(`UPDATE items SET
            price_cents = CASE WHEN ? = 1 AND member_price_cents IS NOT NULL THEN member_price_cents ELSE COALESCE(public_price_cents, price_cents) END,
            member_applied = CASE WHEN ? = 1 AND member_price_cents IS NOT NULL THEN 1 ELSE 0 END
          WHERE domain = ? OR domain LIKE ?`).run(member, member, d, like);
        db.prepare('UPDATE items SET alert_ref_cents = price_cents WHERE alert_ref_cents IS NOT NULL AND (domain = ? OR domain LIKE ?)').run(d, like);
      }
    }
    return next;
  });
}
