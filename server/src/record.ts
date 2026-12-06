import type { Stock } from '@pricewatch/shared';
import { nowIso, tx } from './db.ts';
import type { ItemRow, Repo } from './repo.ts';
import type { Config } from './config.ts';
import { homeStoreFor } from './homestores.ts';
import { effectivePrice, getMemberships, memberProgramFor } from './members.ts';
import { intervalHours } from './sales.ts';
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

/** `hours`: the interval for this listing (sales.ts: faster during a sale at its store). Jitter at most an eighth of it. */
export function nextCheckAt(cfg: Config, now: Date, rand = Math.random, hours = cfg.CHECK_INTERVAL_HOURS): string {
  const jitter = (rand() * 2 - 1) * Math.min(cfg.CHECK_JITTER_MINUTES, (hours * 60) / 8) * 60_000;
  return nowIso(new Date(now.getTime() + hours * 3_600_000 + jitter));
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
      const last = repo.lastReading(itemId); // server or browse: a drop already seen while browsing isn't news
      // Your price: the member price where you're in the store's program (members.ts).
      const publicCents = p.priceCents ?? null;
      const memberCents = publicCents !== null ? p.memberPriceCents ?? null : null;
      const member = !!memberProgramFor(getMemberships(repo.db), before.domain);
      const price = effectivePrice(publicCents, memberCents, member);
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
        repo.addHistory(itemId, at, price, p.wasPriceCents ?? null, stock, 'server', { publicCents, memberCents });
        ev.historyId = Number((repo.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id);
      }
      repo.db.prepare(`UPDATE items SET
          price_cents = COALESCE(?, price_cents), was_price_cents = ?, stock = ?,
          title = CASE WHEN title = '' OR title_edited = 0 THEN COALESCE(?, title) ELSE title END,
          store = CASE WHEN ? IS NOT NULL AND store IN (domain, 'www.' || domain) THEN ? ELSE store END,
          image_url = COALESCE(image_url, ?), gtin = COALESCE(gtin, ?), mpn = COALESCE(mpn, ?), sku = COALESCE(sku, ?), brand = COALESCE(brand, ?),
          marketplace = CASE WHEN ? THEN ? ELSE COALESCE(?, marketplace) END,
          seller = CASE WHEN ? THEN ? ELSE seller END, ships_from = CASE WHEN ? THEN ? ELSE ships_from END, availability = CASE WHEN ? THEN ? ELSE availability END,
          last_status = 'ok', last_error = NULL, last_checked_at = ?, last_ok_at = ?, baseline_at = COALESCE(baseline_at, ?),
          retry_attempt = 0, fail_streak = 0, broken_alerted = 0, next_check_at = ?
        WHERE id = ?`).run(
        price, p.wasPriceCents ?? null, stock, p.title ?? null, siteStore, siteStore, p.imageUrl ?? null, p.gtin ?? null, p.mpn ?? null, p.sku ?? null, p.brand ?? null,
        ...buyBoxArgs(p),
        at, at, at, nextCheckAt(cfg, now, Math.random, intervalHours(repo.db, before.domain, cfg, now)), itemId);
      if (publicCents !== null) {
        repo.db.prepare('UPDATE items SET public_price_cents = ?, member_price_cents = ?, member_applied = ? WHERE id = ?')
          .run(publicCents, memberCents, member && memberCents !== null ? 1 : 0, itemId);
      }
      // Stock at your home store: only where you chose one (pages also show a store
      // the site guessed from the server's IP), and remembered with the store it was for.
      const home = homeStoreFor(repo.db, before.domain);
      repo.db.prepare('UPDATE items SET store_stock = ? WHERE id = ?')
        .run(home && p.storeStock ? JSON.stringify({ id: home.id, ...p.storeStock }) : null, itemId);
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
            next_check_at = ? WHERE id = ?`).run(status, error, at, streak, nextCheckAt(cfg, now, Math.random, intervalHours(repo.db, before.domain, cfg, now)), itemId);
      }
    }
    ev.item = repo.item(itemId)!;
    return ev;
  });
}

/**
 * A page that reports its buy box (seller or availability line: Amazon AU)
 * replaces all of it, gaps included: a listing that loses its featured offer
 * mustn't keep saying "Sold by Prismtek". Other pages only ever add a
 * marketplace flag (Bunnings).
 */
export function buyBoxArgs(p: { seller?: string | null; shipsFrom?: string | null; availability?: string | null; marketplace?: boolean | null }) {
  const box = p.seller != null || p.availability != null ? 1 : 0;
  const mp = p.marketplace == null ? null : p.marketplace ? 1 : 0;
  return [box, mp, mp, box, p.seller ?? null, box, p.shipsFrom ?? null, box, p.availability ?? null];
}

// ---------- readings from your own browsing ----------

/** At most one reading per listing per 10 minutes (reloads, tabs left open). */
export const OBSERVE_EVERY_MS = 10 * 60_000;

/** What the extension read on a tracked page you had open. */
export interface Observation {
  priceCents: number | null; wasPriceCents: number | null; stock: Stock;
  title?: string | null; imageUrl?: string | null; gtin?: string | null; mpn?: string | null; sku?: string | null; brand?: string | null;
  seller?: string | null; shipsFrom?: string | null; availability?: string | null; marketplace?: boolean | null;
  /**
   * The page's member price (null: none shown). Undefined: an extension older
   * than 0.14, which doesn't send it; where your membership applies its price
   * isn't comparable to yours, so only stock is taken from it.
   */
  memberPriceCents?: number | null;
}
export type ObserveSkip = 'recent' | 'paused' | 'no_price' | 'gone';

/**
 * Store a reading made while browsing. Like a successful check for the
 * listing's price, stock and history (source 'browse'), but it is no server
 * check: no checks row (the watchdog judges the server by those), and the
 * schedule, retries and failure streak are left alone. The first reading of a
 * listing never checked before is its baseline. Returns the event for alerts.
 */
export function recordObservation(repo: Repo, itemId: number, o: Observation, now = new Date()): CheckEvent | { skipped: ObserveSkip } {
  return tx(repo.db, () => {
    const before = repo.item(itemId);
    if (!before) return { skipped: 'gone' as const };
    if (before.paused) return { skipped: 'paused' as const };
    if (before.last_seen_at && now.getTime() - Date.parse(before.last_seen_at) < OBSERVE_EVERY_MS) return { skipped: 'recent' as const };
    // A hidden price is only a reading when the page says it's out of stock.
    if (o.priceCents === null && o.stock !== 'out_of_stock') return { skipped: 'no_price' as const };

    const at = nowIso(now);
    const last = repo.lastReading(itemId);
    const member = !!memberProgramFor(getMemberships(repo.db), before.domain);
    const oldClient = member && o.memberPriceCents === undefined;
    const publicCents = oldClient ? before.public_price_cents : o.priceCents;
    const memberCents = oldClient ? before.member_price_cents : publicCents !== null ? o.memberPriceCents ?? null : null;
    const price = oldClient ? before.price_cents : effectivePrice(publicCents, memberCents, member);
    const was = o.wasPriceCents !== null && price !== null && o.wasPriceCents > price ? o.wasPriceCents : null;
    const ev: CheckEvent = {
      item: before, before, trigger: 'browse', baseline: !before.baseline_at, retrying: false, becameBroken: false,
      outcome: { status: 'ok', durationMs: 0, result: { ok: true, extractor: 'browse', store: before.store, version: 'browse', sources: {}, product: { priceCents: price ?? undefined, wasPriceCents: was ?? undefined, stock: o.stock } } },
      prev: last ? { priceCents: last.price_cents, stock: last.stock } : undefined,
      next: { priceCents: price, stock: o.stock },
    };
    const priceChanged = price !== null && price !== last?.price_cents;
    if (!last || priceChanged || o.stock !== last.stock) {
      repo.addHistory(itemId, at, price, was, o.stock, 'browse', { publicCents, memberCents });
      ev.historyId = Number((repo.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id);
    }
    repo.db.prepare(`UPDATE items SET
        price_cents = COALESCE(?, price_cents), was_price_cents = ?, stock = ?, last_seen_at = ?, baseline_at = COALESCE(baseline_at, ?),
        image_url = COALESCE(image_url, ?), gtin = COALESCE(gtin, ?), mpn = COALESCE(mpn, ?), sku = COALESCE(sku, ?), brand = COALESCE(brand, ?),
        marketplace = CASE WHEN ? THEN ? ELSE COALESCE(?, marketplace) END,
        seller = CASE WHEN ? THEN ? ELSE seller END, ships_from = CASE WHEN ? THEN ? ELSE ships_from END, availability = CASE WHEN ? THEN ? ELSE availability END
      WHERE id = ?`).run(price, was, o.stock, at, at, o.imageUrl ?? null, o.gtin ?? null, o.mpn ?? null, o.sku ?? null, o.brand ?? null, ...buyBoxArgs(o), itemId);
    if (!oldClient && publicCents !== null) {
      repo.db.prepare('UPDATE items SET public_price_cents = ?, member_price_cents = ?, member_applied = ? WHERE id = ?')
        .run(publicCents, memberCents, member && memberCents !== null ? 1 : 0, itemId);
    }
    ev.item = repo.item(itemId)!;
    return ev;
  });
}
