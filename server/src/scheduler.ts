import type { FastifyBaseLogger } from 'fastify';
import { nowIso } from './db.ts';
import type { Config } from './config.ts';
import type { ItemRow, Repo } from './repo.ts';
import { recordCheck, type CheckEvent } from './record.ts';
import { intervalHours } from './sales.ts';
import type { CheckFn, CheckOutcome, Trigger } from './checker/types.ts';

export type EventHandler = (ev: CheckEvent) => Promise<void> | void;

/**
 * Runs due checks politely: at most CHECK_CONCURRENCY at once, one at a time per
 * domain, and at least DOMAIN_GAP_SECONDS (plus up to 50% jitter) between hits
 * on the same domain. Due times live in the database, so restarts don't cause
 * a burst of checks.
 */
export class Scheduler {
  private timer?: NodeJS.Timeout;
  private running = 0;
  private busyDomains = new Set<string>();
  /** Earliest time each domain may be hit again. */
  private domainReadyAt = new Map<string, number>();
  private inflight = new Map<number, Promise<CheckEvent | undefined>>();
  private stopped = true;
  private pulledAt = 0;

  private readonly repo: Repo;
  private readonly cfg: Config;
  private readonly check: CheckFn;
  private readonly log: FastifyBaseLogger;
  private readonly onEvent: EventHandler;
  private readonly tickMs: number;
  private readonly rand: () => number;

  constructor(repo: Repo, cfg: Config, check: CheckFn, log: FastifyBaseLogger,
    onEvent: EventHandler = () => {}, tickMs = 10_000, rand: () => number = Math.random) {
    this.repo = repo; this.cfg = cfg; this.check = check; this.log = log;
    this.onEvent = onEvent; this.tickMs = tickMs; this.rand = rand;
  }

  start() {
    this.stopped = false;
    const loop = () => {
      if (this.stopped) return;
      this.tick();
      this.timer = setTimeout(loop, this.tickMs);
    };
    loop();
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    await Promise.allSettled(this.inflight.values());
  }

  /** Start as many due checks as the limits allow. Returns the item ids started. */
  tick(now = new Date()): number[] {
    if (now.getTime() - this.pulledAt >= 5 * 60_000) { this.pulledAt = now.getTime(); this.pullIn(now); }
    const started: number[] = [];
    if (this.running >= this.cfg.CHECK_CONCURRENCY) return started;
    for (const item of this.repo.dueItems(nowIso(now))) {
      if (this.running >= this.cfg.CHECK_CONCURRENCY) break;
      if (this.inflight.has(item.id) || !this.domainFree(item.domain, now.getTime())) continue;
      void this.run(item, item.retry_attempt > 0 ? 'retry' : item.last_checked_at ? 'schedule' : 'added');
      started.push(item.id);
    }
    return started;
  }

  /**
   * When a sale starts at a store, its listings were scheduled at the usual
   * rate: bring each next check forward to the sale rate from its last check
   * (not before now). Retries keep their own times. Returns how many moved.
   */
  pullIn(now = new Date()): number {
    const db = this.repo.db;
    const rows = db.prepare(`SELECT id, domain, last_checked_at, next_check_at FROM items
      WHERE paused = 0 AND browse_only = 0 AND retry_attempt = 0 AND last_checked_at IS NOT NULL`).all() as { id: number; domain: string; last_checked_at: string; next_check_at: string }[];
    const hoursFor = new Map<string, number>();
    let moved = 0;
    for (const r of rows) {
      if (!hoursFor.has(r.domain)) hoursFor.set(r.domain, intervalHours(db, r.domain, this.cfg, now));
      const h = hoursFor.get(r.domain)!;
      if (h >= this.cfg.CHECK_INTERVAL_HOURS) continue;
      const due = Math.max(now.getTime(), Date.parse(r.last_checked_at) + h * 3_600_000);
      if (due < Date.parse(r.next_check_at)) { db.prepare('UPDATE items SET next_check_at = ? WHERE id = ?').run(nowIso(new Date(due)), r.id); moved++; }
    }
    return moved;
  }

  /**
   * Check one item now (the "check now" button). Waits for any check already
   * running on the same domain, but skips the usual gap: it's one request on demand.
   */
  async checkNow(itemId: number): Promise<CheckEvent | undefined> {
    const existing = this.inflight.get(itemId);
    if (existing) return existing;
    const item = this.repo.item(itemId);
    if (!item) return undefined;
    for (let i = 0; i < 180 && this.busyDomains.has(item.domain); i++) await new Promise((r) => setTimeout(r, 1000));
    return this.run(item, 'manual');
  }

  /**
   * Read a page that isn't tracked yet (the dashboard's "add by URL"). Same
   * politeness as checkNow: waits for a check already running on that store,
   * then one request, and the store's usual gap starts after it. Nothing is
   * recorded.
   */
  async extract(url: string): Promise<CheckOutcome> {
    const domain = new URL(url).hostname.replace(/^www\./, '');
    for (let i = 0; i < 180 && this.busyDomains.has(domain); i++) await new Promise((r) => setTimeout(r, 1000));
    this.running++;
    this.busyDomains.add(domain);
    try {
      const outcome = await this.check(url);
      this.log.info({ url, status: outcome.status, http: outcome.httpStatus, ms: outcome.durationMs }, 'extract');
      return outcome;
    } finally {
      this.running--;
      this.busyDomains.delete(domain);
      this.domainReadyAt.set(domain, Date.now() + this.cfg.DOMAIN_GAP_SECONDS * 1000 * (1 + this.rand() * 0.5));
    }
  }

  /**
   * A slot for one background page load (finding a product at other stores),
   * under the same rules as scheduled checks: within CHECK_CONCURRENCY, nothing
   * else on that domain, and its gap since the last hit has passed. Scheduled
   * checks go first: no slot while one is due and could start. Returns a release
   * function (which starts the domain's gap), or null to try again later.
   */
  tryAcquire(domain: string, now = new Date()): (() => void) | null {
    const t = now.getTime();
    if (this.running >= this.cfg.CHECK_CONCURRENCY || !this.domainFree(domain, t)) return null;
    if (!this.stopped && this.repo.dueItems(nowIso(now), 20).some((i) => !this.inflight.has(i.id) && this.domainFree(i.domain, t))) return null;
    this.running++;
    this.busyDomains.add(domain);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.running--;
      this.busyDomains.delete(domain);
      this.domainReadyAt.set(domain, Date.now() + this.cfg.DOMAIN_GAP_SECONDS * 1000 * (1 + this.rand() * 0.5));
    };
  }

  private domainFree(domain: string, now: number) {
    return !this.busyDomains.has(domain) && (this.domainReadyAt.get(domain) ?? 0) <= now;
  }

  private run(item: ItemRow, trigger: Trigger): Promise<CheckEvent | undefined> {
    this.running++;
    this.busyDomains.add(item.domain);
    const startedAt = new Date();
    const p = (async () => {
      try {
        const outcome = await this.check(item.url);
        const ev = recordCheck(this.repo, this.cfg, item.id, outcome, trigger, startedAt);
        const r = outcome.result?.product;
        this.log.info({ item: item.id, store: item.store, trigger, status: ev?.outcome.status ?? outcome.status, price: r?.priceCents, stock: r?.stock,
          http: outcome.httpStatus, ms: outcome.durationMs, error: outcome.error, retry: ev?.retrying || undefined }, 'check');
        if (ev) await Promise.resolve(this.onEvent(ev)).catch((e) => this.log.error({ err: e, item: item.id }, 'event handler failed'));
        return ev;
      } catch (e) {
        this.log.error({ err: e, item: item.id }, 'check crashed');
        return undefined;
      } finally {
        this.running--;
        this.busyDomains.delete(item.domain);
        this.domainReadyAt.set(item.domain, Date.now() + this.cfg.DOMAIN_GAP_SECONDS * 1000 * (1 + this.rand() * 0.5));
        this.inflight.delete(item.id);
      }
    })();
    this.inflight.set(item.id, p);
    return p;
  }

  get stats() {
    return { running: this.running, busyDomains: [...this.busyDomains] };
  }
}
