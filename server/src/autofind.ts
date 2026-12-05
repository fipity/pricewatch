// Automatic re-search: every FIND_EVERY_DAYS, each product is searched again at
// the stores it isn't at, with the stores you ticked last time. One a night,
// between 01:00 and 05:00 local, the longest-waiting product first, through the
// finder's usual queue (and so the per-store gaps). The finder alerts only when
// something new turns up.
import type { Config } from './config.ts';
import type { Repo } from './repo.ts';
import type { Finder } from './finder.ts';
import { localDate, partsIn } from './backups.ts';

/** Local hours [from, to): the night window. */
export const NIGHT = { from: 1, to: 5 } as const;
const KEY_NIGHT = 'autofind.night'; // local date of the night's automatic find
const DAY = 86_400_000;

type Log = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };

export interface Due { groupId: number; name: string; lastAt: string; dueAt: string }

/** When a product is next searched automatically: its last find (or when it was added) plus the interval. Null when off or opted out. */
export function dueAt(lastAt: string, everyDays: number): string | null {
  return everyDays > 0 ? new Date(Date.parse(lastAt) + everyDays * DAY).toISOString() : null;
}

/**
 * Products due for an automatic search, longest waiting first: opted in, with
 * at least one listing not paused, nothing queued or running for them, and
 * their last find (any kind; never searched: when the product was added) at
 * least `everyDays` ago.
 */
export function dueProducts(repo: Repo, everyDays: number, now = new Date()): Due[] {
  if (everyDays <= 0) return [];
  const rows = repo.db.prepare(`
    SELECT g.id, g.name, COALESCE((SELECT MAX(r.created_at) FROM find_runs r WHERE r.group_id = g.id), g.created_at) AS last_at
    FROM groups g
    WHERE g.auto_find = 1
      AND EXISTS (SELECT 1 FROM items i WHERE i.group_id = g.id AND i.paused = 0)
      AND NOT EXISTS (SELECT 1 FROM find_runs r WHERE r.group_id = g.id AND r.status IN ('queued', 'running'))
    ORDER BY last_at, g.id`).all() as { id: number; name: string; last_at: string }[];
  // SQLite's created_at default and nowIso() are both ISO UTC, so they compare as text.
  return rows
    .map((r) => ({ groupId: r.id, name: r.name, lastAt: r.last_at, dueAt: dueAt(r.last_at, everyDays)! }))
    .filter((d) => Date.parse(d.dueAt) <= now.getTime());
}

export class AutoFinder {
  private readonly repo: Repo;
  private readonly cfg: Config;
  private readonly finder: () => Finder;
  private readonly log: Log;

  constructor(repo: Repo, cfg: Config, finder: () => Finder, log: Log) {
    this.repo = repo; this.cfg = cfg; this.finder = finder; this.log = log;
  }

  /**
   * Called every minute. Inside the night window, if tonight hasn't had its
   * automatic find, start one for the longest-waiting due product (skipping
   * products with no store left to search). Returns the find's id, if started.
   */
  tick(now = new Date()): number | null {
    if (this.cfg.FIND_EVERY_DAYS <= 0) return null;
    const p = partsIn(now, this.cfg.TIMEZONE);
    if (p.hh < NIGHT.from || p.hh >= NIGHT.to) return null;
    const night = localDate(p);
    if (this.get() === night) return null;
    for (const d of dueProducts(this.repo, this.cfg.FIND_EVERY_DAYS, now)) {
      const stores = this.finder().defaultStoresFor(d.groupId);
      if (!stores.length) continue; // it's at every store you search, or you unticked the rest
      const id = this.finder().start(d.groupId, stores, { auto: true });
      this.repo.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY_NIGHT, night);
      this.log.info({ find: id, group: d.groupId, stores: stores.length, waiting: `since ${d.lastAt}` }, 'automatic find started');
      return id;
    }
    return null;
  }

  private get(): string | null {
    return (this.repo.db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY_NIGHT) as { value: string } | undefined)?.value ?? null;
  }
}
