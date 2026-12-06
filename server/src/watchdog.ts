// The checker's own health. Every 15 minutes (and right before a "broken"
// alert would go out) the watchdog looks for signs that pricewatch itself is
// in trouble, rather than one store's page changing:
//   - no successful check for 12 hours while items are waiting to be checked,
//   - Chromium won't start,
//   - 80 % or more of the last 6 hours' checks failed, at 3 or more stores.
// It alerts once when that starts ("pricewatch is unwell", high priority) and
// once when checks work again. While it's unwell, per-item "broken" alerts are
// held: one alert about the cause instead of one per listing.
import type { Config } from './config.ts';
import type { Repo } from './repo.ts';
import { intervalHours } from './sales.ts';
import type { Alert } from './alerts.ts';

type Log = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };

export const STALE_HOURS = 12;
export const FAIL_WINDOW_HOURS = 6;
export const FAIL_SHARE = 0.8;
export const FAIL_STORES = 3;
/** Fewer checks than this in the window says nothing either way. */
export const MIN_CHECKS = 5;
export const EVERY_MS = 15 * 60_000;

export type Reason = 'stale' | 'chromium' | 'failing';
export interface BrowserHealth { lastError: { at: string; message: string } | null; lastOkAt: string | null }
export interface Health { unwell: boolean; since: string | null; reasons: Reason[]; details: string[]; checkedAt: string | null }

const KEY = 'watchdog';
const H = 3_600_000;

export class Watchdog {
  private readonly repo: Repo;
  private readonly cfg: Config;
  private readonly browser: () => BrowserHealth;
  private readonly alert: (a: Alert) => Promise<unknown>;
  private readonly log: Log;
  private readonly startedAt: Date;
  private lastRun = 0;

  constructor(repo: Repo, cfg: Config, browser: () => BrowserHealth, alert: (a: Alert) => Promise<unknown>, log: Log, startedAt = new Date()) {
    this.repo = repo; this.cfg = cfg; this.browser = browser; this.alert = alert; this.log = log; this.startedAt = startedAt;
  }

  /** Called every minute; looks every 15. */
  async tick(now = new Date()) {
    if (now.getTime() - this.lastRun < EVERY_MS) return this.state();
    return this.evaluate(now);
  }

  get unwell() { return this.state().unwell; }

  /** What's wrong right now (empty: nothing). */
  problems(now = new Date(), since?: string): { reasons: Reason[]; details: string[] } {
    const reasons: Reason[] = [];
    const details: string[] = [];
    const t = now.getTime();
    const iso = (ms: number) => new Date(ms).toISOString();
    const db = this.repo.db;

    // Chromium: its last launch failed (and none has worked since).
    const b = this.browser();
    if (b.lastError && (!b.lastOkAt || b.lastOkAt < b.lastError.at)) {
      reasons.push('chromium');
      details.push(`The server's browser (Chromium) won't start: ${b.lastError.message.slice(0, 160)}`);
    }

    // (Browse-only listings are never checked by the server: they don't count here.)
    // Stale: items waiting, and nothing checked fine for 12 hours. Not in the
    // first hour after a start (it's catching up), nor with the scheduler off.
    const active = (db.prepare('SELECT COUNT(*) AS n FROM items WHERE paused = 0 AND browse_only = 0').get() as { n: number }).n;
    if (active && this.cfg.SCHEDULER === 'on' && t - this.startedAt.getTime() >= H) {
      const due = (db.prepare('SELECT COUNT(*) AS n FROM items WHERE paused = 0 AND browse_only = 0 AND next_check_at <= ?').get(iso(t)) as { n: number }).n;
      const lastOk = (db.prepare("SELECT MAX(started_at) AS at FROM checks WHERE status = 'ok'").get() as { at: string | null }).at;
      // Never checked fine: count from when the oldest active item was added.
      const from = lastOk ?? (db.prepare('SELECT MIN(created_at) AS at FROM items WHERE paused = 0 AND browse_only = 0').get() as { at: string }).at;
      // During a sale listings are checked faster: three missed sale checks is stale.
      const domains = (db.prepare('SELECT DISTINCT domain FROM items WHERE paused = 0 AND browse_only = 0').all() as { domain: string }[]).map((r) => r.domain);
      const fastest = Math.min(...domains.map((d) => intervalHours(db, d, this.cfg, now)));
      const staleHours = Math.min(STALE_HOURS, Math.max(4, fastest * 3));
      if (due && t - Date.parse(from) >= staleHours * H) {
        reasons.push('stale');
        details.push(`No check has worked for ${Math.floor((t - Date.parse(from)) / H)} hours, and ${due} listing${due === 1 ? ' is' : 's are'} waiting.`);
      }
    }

    // Failing: most recent checks failed, at several stores (not one store's page change).
    const window = since && Date.parse(since) > t - FAIL_WINDOW_HOURS * H ? since : iso(t - FAIL_WINDOW_HOURS * H);
    const rows = db.prepare('SELECT c.status, i.domain FROM checks c JOIN items i ON i.id = c.item_id WHERE c.started_at >= ?').all(window) as { status: string; domain: string }[];
    const failed = rows.filter((r) => r.status !== 'ok');
    const stores = new Set(failed.map((r) => r.domain));
    if (rows.length >= MIN_CHECKS && failed.length / rows.length >= FAIL_SHARE && stores.size >= FAIL_STORES) {
      reasons.push('failing');
      const kinds = [...new Set(failed.map((r) => r.status))].join(', ');
      details.push(`${failed.length} of the last ${rows.length} checks failed (${kinds}), at ${stores.size} stores.`);
    }
    return { reasons, details };
  }

  /**
   * Look now and act on a change. Becoming unwell needs any problem. Getting
   * well needs no problem, judged on checks since it became unwell, and checks
   * working again at a few stores (the bad hours still in the 6-hour window
   * don't keep it unwell).
   */
  async evaluate(now = new Date()): Promise<Health> {
    this.lastRun = now.getTime();
    const prev = this.state();
    const { reasons, details } = this.problems(now, prev.unwell ? prev.since ?? undefined : undefined);
    const at = now.toISOString();

    if (!prev.unwell && reasons.length) {
      const next: Health = { unwell: true, since: at, reasons, details, checkedAt: at };
      this.save(next);
      this.log.warn({ reasons, details }, 'pricewatch is unwell');
      await this.alert({
        kind: 'unwell', itemId: null, dedupeKey: `unwell:${at}`, priority: 'high', title: 'pricewatch is unwell',
        message: `${details.join('\n')}\nAlerts about single listings are held until it's working again.`, tags: ['rotating_light'],
      }).catch(() => {});
      return next;
    }
    if (prev.unwell && !reasons.length && this.recovered(prev.since!)) {
      const next: Health = { unwell: false, since: null, reasons: [], details: [], checkedAt: at };
      this.save(next);
      const hours = Math.max(1, Math.round((now.getTime() - Date.parse(prev.since!)) / H));
      this.log.info({ since: prev.since }, 'pricewatch is working again');
      await this.alert({
        kind: 'recovered', itemId: null, dedupeKey: `recovered:${prev.since}`, priority: 'default', title: 'pricewatch is working again',
        message: `Checks are working again (it was unwell for about ${hours} hour${hours === 1 ? '' : 's'}).`, tags: ['white_check_mark'],
      }).catch(() => {});
      return next;
    }
    const next: Health = prev.unwell ? { ...prev, reasons: reasons.length ? reasons : prev.reasons, details: details.length ? details : prev.details, checkedAt: at } : { ...prev, checkedAt: at };
    this.save(next);
    return next;
  }

  /** Checks since `since` worked at min(3, stores tracked) stores. */
  private recovered(since: string): boolean {
    const stores = (this.repo.db.prepare('SELECT COUNT(DISTINCT domain) AS n FROM items WHERE paused = 0 AND browse_only = 0').get() as { n: number }).n;
    if (!stores) return true;
    const okStores = (this.repo.db.prepare("SELECT COUNT(DISTINCT i.domain) AS n FROM checks c JOIN items i ON i.id = c.item_id WHERE c.status = 'ok' AND c.started_at >= ?").get(since) as { n: number }).n;
    return okStores >= Math.min(FAIL_STORES, stores);
  }

  /**
   * Before a "broken" alert goes out: look now (not at the next 15-minute
   * mark), so the first broken listing of a bad night already counts. True:
   * hold the alert.
   */
  async holdBroken(now = new Date()): Promise<boolean> {
    return (await this.evaluate(now)).unwell;
  }

  state(): Health {
    const r = this.repo.db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY) as { value: string } | undefined;
    return r ? JSON.parse(r.value) as Health : { unwell: false, since: null, reasons: [], details: [], checkedAt: null };
  }

  private save(h: Health) {
    this.repo.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify(h));
  }
}
