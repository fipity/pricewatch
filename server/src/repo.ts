import type { Stock } from '@pricewatch/shared';
import { nowIso, tx, type DB } from './db.ts';

export interface ItemRow {
  id: number; group_id: number; url: string; store: string; domain: string; title: string; image_url: string | null;
  currency: string; gtin: string | null; mpn: string | null; sku: string | null; brand: string | null;
  alert_any_drop: number; drop_threshold_pct: number | null; alert_back_in_stock: number;
  target_price_cents: number | null; target_alerted: number;
  price_cents: number | null; was_price_cents: number | null; stock: Stock;
  last_status: string | null; last_error: string | null; last_checked_at: string | null; last_ok_at: string | null;
  baseline_at: string | null; alert_ref_cents: number | null;
  next_check_at: string; retry_attempt: number; fail_streak: number; broken_alerted: number; paused: number; created_at: string;
  browse_only: number; last_seen_at: string | null;
  /** 1 = a marketplace seller's item, 0 = the store's own, null = not known. */
  marketplace: number | null;
  /** "It's the same product": identitySig() when it was said (identity.ts). */
  identity_ok: string | null;
  /** The buy box, where the page says: seller ("Amazon AU", "Prismtek"), shipper when someone else, availability line. */
  seller: string | null; ships_from: string | null; availability: string | null;
  /** 1 once the title was edited by hand: checks then leave it alone. */
  title_edited: number;
  /** JSON { id, stock, note? }: stock at your home store at the last check (homestores.ts). */
  store_stock: string | null;
  /** The price everyone pays, and the member price (members.ts); price_cents is yours. */
  public_price_cents: number | null; member_price_cents: number | null; member_applied: number;
}
export interface PurchaseRow { id: number; item_id: number; price_cents: number; bought_on: string; window: string; alerted_cents: number | null; created_at: string }
export interface GroupRow { id: number; name: string; gtin: string | null; mpn: string | null; created_at: string; auto_find: number }
export interface HistoryRow { id: number; item_id: number; observed_at: string; price_cents: number | null; was_price_cents: number | null; stock: Stock; source: string; public_price_cents?: number | null; member_price_cents?: number | null }

export interface NewItem {
  url: string; store: string; domain: string; title: string; imageUrl?: string | null; currency?: string;
  gtin?: string | null; mpn?: string | null; sku?: string | null; brand?: string | null;
  groupId?: number | null; alertAnyDrop?: boolean; dropThresholdPct?: number | null; alertBackInStock?: boolean;
  targetPriceCents?: number | null;
  /** No server checks: prices come from your visits (stores that block the server). */
  browseOnly?: boolean;
  /** The title is the page's own (default: yours, kept as given). */
  titleFromPage?: boolean;
  /** What the extension saw when the item was added; stored as history, never alerted on. */
  /** What the add form saw. priceCents is your price; publicCents/memberCents the two the page showed (members.ts). */
  seen?: { priceCents?: number | null; wasPriceCents?: number | null; stock?: Stock; publicCents?: number | null; memberCents?: number | null; memberApplied?: boolean };
}

/** The last good reading, by a server check or while browsing. */
export const lastReadAt = (r: Pick<ItemRow, 'last_ok_at' | 'last_seen_at'>): string | null =>
  !r.last_seen_at ? r.last_ok_at : !r.last_ok_at || r.last_seen_at > r.last_ok_at ? r.last_seen_at : r.last_ok_at;

export const itemPublic = (r: ItemRow, defaultThreshold: number) => ({
  id: r.id, groupId: r.group_id, url: r.url, store: r.store, domain: r.domain, title: r.title, imageUrl: r.image_url,
  currency: r.currency, gtin: r.gtin, mpn: r.mpn, sku: r.sku, brand: r.brand,
  settings: {
    alertAnyDrop: !!r.alert_any_drop,
    dropThresholdPct: r.drop_threshold_pct ?? defaultThreshold,
    customThreshold: r.drop_threshold_pct !== null,
    alertBackInStock: !!r.alert_back_in_stock,
    targetPriceCents: r.target_price_cents,
  },
  priceCents: r.price_cents, wasPriceCents: r.was_price_cents, stock: r.stock,
  lastStatus: r.last_status, lastError: r.last_error, lastCheckedAt: r.last_checked_at, lastOkAt: r.last_ok_at,
  nextCheckAt: r.next_check_at, failStreak: r.fail_streak, paused: !!r.paused, createdAt: r.created_at,
  browseOnly: !!r.browse_only, lastSeenAt: r.last_seen_at,
  marketplace: r.marketplace === null ? null : !!r.marketplace,
  seller: r.seller, shipsFrom: r.ships_from, availability: r.availability,
});
export type ItemPublic = ReturnType<typeof itemPublic>;

const prices = (seen: NonNullable<NewItem['seen']>) => ({ publicCents: seen.publicCents !== undefined ? seen.publicCents : seen.priceCents ?? null, memberCents: seen.memberCents ?? null });

export class Repo {
  readonly db: DB;
  constructor(db: DB) { this.db = db; }

  item(id: number): ItemRow | undefined {
    return this.db.prepare('SELECT * FROM items WHERE id = ?').get(id) as unknown as ItemRow | undefined;
  }
  itemByUrl(url: string): ItemRow | undefined {
    return this.db.prepare('SELECT * FROM items WHERE url = ?').get(url) as unknown as ItemRow | undefined;
  }
  items(): ItemRow[] {
    return this.db.prepare('SELECT * FROM items ORDER BY group_id, id').all() as unknown as ItemRow[];
  }
  itemsInGroup(groupId: number): ItemRow[] {
    return this.db.prepare('SELECT * FROM items WHERE group_id = ? ORDER BY id').all(groupId) as unknown as ItemRow[];
  }
  dueItems(now: string, limit = 50): ItemRow[] {
    return this.db.prepare('SELECT * FROM items WHERE paused = 0 AND browse_only = 0 AND next_check_at <= ? ORDER BY next_check_at LIMIT ?').all(now, limit) as unknown as ItemRow[];
  }

  group(id: number): GroupRow | undefined {
    return this.db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as unknown as GroupRow | undefined;
  }
  groups(): GroupRow[] {
    return this.db.prepare('SELECT * FROM groups ORDER BY id').all() as unknown as GroupRow[];
  }

  createGroup(name: string, gtin?: string | null, mpn?: string | null): number {
    const r = this.db.prepare('INSERT INTO groups (name, gtin, mpn) VALUES (?, ?, ?)').run(name, gtin ?? null, mpn ?? null);
    return Number(r.lastInsertRowid);
  }

  /** Create an item (and a new group unless groupId is given). Due for its first check right away. */
  createItem(n: NewItem, now = new Date()): ItemRow {
    return tx(this.db, () => {
      const groupId = n.groupId ?? this.createGroup(n.title, n.gtin, n.mpn);
      if (n.groupId) this.db.prepare('UPDATE groups SET gtin = COALESCE(gtin, ?), mpn = COALESCE(mpn, ?) WHERE id = ?').run(n.gtin ?? null, n.mpn ?? null, n.groupId);
      const r = this.db.prepare(`INSERT INTO items
        (group_id, url, store, domain, title, image_url, currency, gtin, mpn, sku, brand,
         alert_any_drop, drop_threshold_pct, alert_back_in_stock, target_price_cents, next_check_at, browse_only, title_edited)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        groupId, n.url, n.store, n.domain, n.title, n.imageUrl ?? null, n.currency ?? 'AUD', n.gtin ?? null, n.mpn ?? null,
        n.sku ?? null, n.brand ?? null, n.alertAnyDrop === false ? 0 : 1, n.dropThresholdPct ?? null,
        n.alertBackInStock === false ? 0 : 1, n.targetPriceCents ?? null, nowIso(now), n.browseOnly ? 1 : 0, n.titleFromPage ? 0 : 1);
      const id = Number(r.lastInsertRowid);
      const seen = n.seen && (n.seen.priceCents != null || n.seen.stock) ? n.seen : null;
      if (seen && n.browseOnly) {
        // No server check will set a baseline: what you saw when adding it is the
        // first reading (its baseline, never alerted), as if seen while browsing.
        const at = nowIso(now);
        this.addHistory(id, at, seen.priceCents ?? null, seen.wasPriceCents ?? null, seen.stock ?? 'unknown', 'browse', prices(seen));
        this.db.prepare('UPDATE items SET price_cents = ?, was_price_cents = ?, stock = ?, baseline_at = ?, last_seen_at = ?, alert_ref_cents = ? WHERE id = ?')
          .run(seen.priceCents ?? null, seen.wasPriceCents ?? null, seen.stock ?? 'unknown', at, at, seen.priceCents ?? null, id);
      } else if (seen) {
        this.addHistory(id, nowIso(now), seen.priceCents ?? null, seen.wasPriceCents ?? null, seen.stock ?? 'unknown', 'extension', prices(seen));
      }
      if (seen) {
        const pr = prices(seen);
        this.db.prepare('UPDATE items SET public_price_cents = ?, member_price_cents = ?, member_applied = ? WHERE id = ?').run(pr.publicCents, pr.memberCents, seen.memberApplied ? 1 : 0, id);
      }
      return this.item(id)!;
    });
  }

  updateItem(id: number, patch: Partial<Pick<ItemRow, 'title' | 'alert_any_drop' | 'drop_threshold_pct' | 'alert_back_in_stock' | 'target_price_cents' | 'target_alerted' | 'group_id' | 'paused' | 'next_check_at'
    | 'browse_only' | 'identity_ok' | 'title_edited' | 'retry_attempt' | 'fail_streak' | 'broken_alerted' | 'last_status' | 'last_error'>>) {
    const keys = Object.keys(patch) as (keyof typeof patch)[];
    if (!keys.length) return;
    this.db.prepare(`UPDATE items SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k] ?? null), id);
  }

  /** Delete an item; removes its group too if that leaves the group empty. */
  // ---------- purchases ("I bought this") ----------

  addPurchase(itemId: number, priceCents: number, boughtOn: string, window: string, now = new Date()): PurchaseRow {
    const r = this.db.prepare('INSERT INTO purchases (item_id, price_cents, bought_on, window, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(itemId, priceCents, boughtOn, window, now.toISOString());
    return this.purchase(Number(r.lastInsertRowid))!;
  }
  purchase(id: number): PurchaseRow | undefined {
    return this.db.prepare('SELECT * FROM purchases WHERE id = ?').get(id) as unknown as PurchaseRow | undefined;
  }
  /** The listing's latest purchase (the one alerts and the listing talk about). */
  latestPurchase(itemId: number): PurchaseRow | undefined {
    return this.db.prepare('SELECT * FROM purchases WHERE item_id = ? ORDER BY bought_on DESC, id DESC LIMIT 1').get(itemId) as unknown as PurchaseRow | undefined;
  }
  /** Every listing's latest purchase, by listing id. */
  latestPurchases(): Map<number, PurchaseRow> {
    const rows = this.db.prepare('SELECT * FROM purchases ORDER BY bought_on, id').all() as unknown as PurchaseRow[];
    return new Map(rows.map((r) => [r.item_id, r]));
  }
  setPurchaseAlerted(id: number, cents: number) { this.db.prepare('UPDATE purchases SET alerted_cents = ? WHERE id = ?').run(cents, id); }
  deletePurchase(id: number) { this.db.prepare('DELETE FROM purchases WHERE id = ?').run(id); }

  deleteItem(id: number) {
    tx(this.db, () => {
      const item = this.item(id);
      if (!item) return;
      this.db.prepare('DELETE FROM items WHERE id = ?').run(id);
      this.deleteGroupIfEmpty(item.group_id);
    });
  }

  deleteGroupIfEmpty(groupId: number) {
    const n = this.db.prepare('SELECT COUNT(*) AS n FROM items WHERE group_id = ?').get(groupId) as { n: number };
    if (n.n === 0) this.db.prepare('DELETE FROM groups WHERE id = ?').run(groupId);
  }

  /** `prices`: the two the page showed (members.ts), when price is your price from them. */
  addHistory(itemId: number, at: string, price: number | null, was: number | null, stock: Stock, source = 'server', prices?: { publicCents: number | null; memberCents: number | null }) {
    this.db.prepare('INSERT INTO price_history (item_id, observed_at, price_cents, was_price_cents, stock, source, public_price_cents, member_price_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(itemId, at, price, was, stock, source, prices ? prices.publicCents : price, prices?.memberCents ?? null);
  }

  /**
   * The last reading of the listing's price and stock, by a server check or
   * while browsing (not the unconfirmed one from when it was added). Changes
   * are measured from here, whoever saw them, so a drop is alerted once.
   */
  lastReading(itemId: number): HistoryRow | undefined {
    return this.db.prepare("SELECT * FROM price_history WHERE item_id = ? AND source IN ('server', 'browse') ORDER BY observed_at DESC, id DESC LIMIT 1").get(itemId) as unknown as HistoryRow | undefined;
  }

  lastHistory(itemId: number, source?: string): HistoryRow | undefined {
    const sql = source
      ? 'SELECT * FROM price_history WHERE item_id = ? AND source = ? ORDER BY observed_at DESC, id DESC LIMIT 1'
      : 'SELECT * FROM price_history WHERE item_id = ? ORDER BY observed_at DESC, id DESC LIMIT 1';
    return (source ? this.db.prepare(sql).get(itemId, source) : this.db.prepare(sql).get(itemId)) as unknown as HistoryRow | undefined;
  }

  /** History since `from` plus the last point before it, so a chart line starts at the range edge. */
  history(itemId: number, from?: string): HistoryRow[] {
    if (!from) return this.db.prepare('SELECT * FROM price_history WHERE item_id = ? ORDER BY observed_at, id').all(itemId) as unknown as HistoryRow[];
    const before = this.db.prepare('SELECT * FROM price_history WHERE item_id = ? AND observed_at < ? ORDER BY observed_at DESC, id DESC LIMIT 1').get(itemId, from) as unknown as HistoryRow | undefined;
    const rows = this.db.prepare('SELECT * FROM price_history WHERE item_id = ? AND observed_at >= ? ORDER BY observed_at, id').all(itemId, from) as unknown as HistoryRow[];
    return before ? [before, ...rows] : rows;
  }

  checks(itemId: number, limit = 50) {
    return this.db.prepare('SELECT * FROM checks WHERE item_id = ? ORDER BY started_at DESC, id DESC LIMIT ?').all(itemId, limit);
  }
}
