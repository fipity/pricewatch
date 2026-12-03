import type { Stock } from '@pricewatch/shared';
import { nowIso, tx } from './db.ts';
import type { ItemRow, Repo } from './repo.ts';
import type { Config } from './config.ts';
import type { CheckOutcome, Trigger } from './checker/types.ts';

/** What changed in one check, for alerting (phase 3) and logs. */
export interface CheckEvent {
  item: ItemRow;               // the item after the update
  before: ItemRow;             // the item before this check
  outcome: CheckOutcome;
  trigger: Trigger;
  /** First successful server check: sets the baseline, never alerts. */
  baseline: boolean;
  /** State before this check (from the last server observation). */
  prev?: { priceCents: number | null; stock: Stock };
  next?: { priceCents: number | null; stock: Stock };
  /** The price_history row this check created (only when price or stock changed). */
  historyId?: number;
  /** Retry scheduled instead of counting a failure. */
  retrying: boolean;
  /** fail_streak just reached the broken threshold. */
  becameBroken: boolean;
}

export function nextCheckAt(cfg: Config, now: Date, rand = Math.random): string {
  const jitter = (rand() * 2 - 1) * cfg.CHECK_JITTER_MINUTES * 60_000;
  return nowIso(new Date(now.getTime() + cfg.CHECK_INTERVAL_HOURS * 3_600_000 + jitter));
}

/**
 * An out-of-stock page often hides the price. That's a successful check
 * (stock = out, price unknown), not a broken extractor.
 */
export function effectiveStatus(o: CheckOutcome): CheckOutcome['status'] {
  if (o.status === 'price_not_found' && o.result?.product.stock === 'out_of_stock') return 'ok';
  return o.status;
}

/** Store one check's outcome: check log, history on change, item state, scheduling. */
export function recordCheck(repo: Repo, cfg: Config, itemId: number, outcome: CheckOutcome, trigger: Trigger, startedAt: Date, now = new Date()): CheckEvent | undefined {
  return tx(repo.db, () => {
    const before = repo.item(itemId);
    if (!before) return undefined; // deleted while being checked
    const status = effectiveStatus(outcome);
    const p = outcome.result?.product;
    repo.db.prepare(`INSERT INTO checks (item_id, started_at, duration_ms, status, http_status, price_cents, stock, attempt, trigger, extractor, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      itemId, nowIso(startedAt), outcome.durationMs, status, outcome.httpStatus ?? null, p?.priceCents ?? null, p?.stock ?? null,
      before.retry_attempt + 1, trigger, outcome.result?.extractor ?? null, outcome.error ?? outcome.result?.error ?? null);

    const at = nowIso(now);
    const ev: CheckEvent = { item: before, before, outcome: { ...outcome, status }, trigger, baseline: false, retrying: false, becameBroken: false };

    if (status === 'ok' && p) {
      const last = repo.lastHistory(itemId, 'server');
      const price = p.priceCents ?? null;
      const stock = p.stock;
      ev.baseline = !before.baseline_at;
      ev.prev = last ? { priceCents: last.price_cents, stock: last.stock } : undefined;
      ev.next = { priceCents: price, stock };
      // A listing added before its store had an extractor is named after its domain;
      // the first check by the store's own extractor gives it the proper name.
      const siteStore = outcome.result && outcome.result.extractor !== 'generic' ? outcome.result.store : null;
      // A hidden price on an out-of-stock page is not a price change.
      const priceChanged = price !== null && price !== last?.price_cents;
      if (!last || priceChanged || stock !== last.stock) {
        repo.addHistory(itemId, at, price, p.wasPriceCents ?? null, stock, 'server');
        ev.historyId = Number((repo.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id);
      }
      repo.db.prepare(`UPDATE items SET
          price_cents = COALESCE(?, price_cents), was_price_cents = ?, stock = ?,
          title = CASE WHEN title = '' THEN COALESCE(?, title) ELSE title END,
          store = CASE WHEN ? IS NOT NULL AND store IN (domain, 'www.' || domain) THEN ? ELSE store END,
          image_url = COALESCE(image_url, ?), gtin = COALESCE(gtin, ?), mpn = COALESCE(mpn, ?), sku = COALESCE(sku, ?), brand = COALESCE(brand, ?),
          last_status = 'ok', last_error = NULL, last_checked_at = ?, last_ok_at = ?, baseline_at = COALESCE(baseline_at, ?),
          retry_attempt = 0, fail_streak = 0, broken_alerted = 0, next_check_at = ?
        WHERE id = ?`).run(
        price, p.wasPriceCents ?? null, stock, p.title ?? null, siteStore, siteStore, p.imageUrl ?? null, p.gtin ?? null, p.mpn ?? null, p.sku ?? null, p.brand ?? null,
        at, at, at, nextCheckAt(cfg, now), itemId);
    } else {
      const error = outcome.error ?? outcome.result?.error ?? status;
      const canRetry = trigger !== 'manual' && before.retry_attempt < cfg.RETRY_DELAYS_SECONDS.length;
      if (canRetry) {
        const delay = cfg.RETRY_DELAYS_SECONDS[before.retry_attempt]! * 1000;
        ev.retrying = true;
        repo.db.prepare(`UPDATE items SET last_status = ?, last_error = ?, last_checked_at = ?, retry_attempt = retry_attempt + 1, next_check_at = ? WHERE id = ?`)
          .run(status, error, at, nowIso(new Date(now.getTime() + delay)), itemId);
      } else {
        const streak = before.fail_streak + 1;
        ev.becameBroken = streak >= cfg.BROKEN_AFTER_FAILURES && !before.broken_alerted;
        repo.db.prepare(`UPDATE items SET last_status = ?, last_error = ?, last_checked_at = ?, retry_attempt = 0, fail_streak = ?,
            next_check_at = ? WHERE id = ?`).run(status, error, at, streak, nextCheckAt(cfg, now), itemId);
      }
    }
    ev.item = repo.item(itemId)!;
    return ev;
  });
}
