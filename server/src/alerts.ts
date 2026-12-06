import { formatCents } from '@pricewatch/shared';
import { nowIso, tx } from './db.ts';
import type { Config } from './config.ts';
import { lastReadAt, type ItemRow, type Repo } from './repo.ts';
import type { CheckEvent } from './record.ts';
import { priceStats } from './stats.ts';
import { alertHint, FRESH_DAYS, hintsFor } from './pricematch.ts';
import { unflagged } from './identity.ts';
import { canRecover, purchaseDropLines, type PurchaseWindow } from './aftersales.ts';
import { localDate, partsIn } from './backups.ts';
import { salesOn } from './sales.ts';

/** Amazon's "No featured offer: see all buying options". */
export const noOffer = (availability: string | null | undefined) => !!availability?.startsWith('No featured offer');

export type AlertKind = 'drop' | 'big_drop' | 'back_in_stock' | 'target' | 'bought_drop' | 'broken' | 'found' | 'unwell' | 'recovered' | 'backup_failed' | 'summary' | 'sale_start' | 'sale_report' | 'test';

export interface Alert {
  kind: AlertKind;
  itemId: number | null;
  /** Unique per real change, so retries, restarts and re-checks never repeat an alert. */
  dedupeKey: string;
  priority: 'default' | 'high';
  title: string;
  message: string;
  tags: string[];
  url?: string;
}

const PRIORITY_NUM = { default: 3, high: 4 } as const;
const PRICE_KINDS: AlertKind[] = ['drop', 'big_drop', 'target'];
/** What a "down since you bought it" alert says for them. */
const TAKEN_OVER: AlertKind[] = ['drop', 'big_drop', 'target', 'back_in_stock'];
/** Readings while browsing don't repeat an alert from this long ago or less. */
export const REPEAT_WINDOW_MS = 7 * 86_400_000;
const money = (c: number) => formatCents(c);
const pct = (from: number, to: number) => ((from - to) / from) * 100;
const fmtPct = (p: number) => `${p >= 10 ? Math.round(p) : Math.round(p * 10) / 10}%`;
const short = (t: string) => (t.length > 80 ? t.slice(0, 77) + '…' : t);

/**
 * Decide which alerts one check produces. Rules (docs/PLAN.md):
 * - The first server check is the baseline: no alerts.
 * - Any drop vs the last known price → normal alert (if the item wants them).
 * - A drop of at least the threshold, measured from the reference price, → one
 *   high-priority alert instead. The reference is the price at the last big-drop
 *   alert (or the baseline), and moves up when the price rises above it, so a run
 *   of small drops still triggers once the total passes the threshold.
 * - out_of_stock → in_stock → back-in-stock alert.
 * - Third failed check in a row → one "extractor probably broken" alert.
 * - Target price: see targetAlert (also on the baseline check).
 * `ctx.note` (from price stats, e.g. "Lowest in 90 days") is added to drop and target alerts.
 * Returns the alerts plus the new reference price and target state to store.
 */
export function decideAlerts(ev: CheckEvent, cfg: Config, ctx: { note?: string | null } = {}): { alerts: Alert[]; refCents: number | null; targetAlerted: number } {
  const { item, before } = ev;
  const alerts: Alert[] = [];
  let ref = before.alert_ref_cents;
  let targetAlerted = before.target_alerted;
  const title = short(item.title);

  if (ev.becameBroken) {
    alerts.push({
      kind: 'broken', itemId: item.id, dedupeKey: `${item.id}:broken:${before.last_ok_at ?? before.created_at}`, priority: 'default',
      title: `Check failing: ${title}`,
      message: `${item.store}: ${item.fail_streak} checks in a row failed (${item.last_error ?? item.last_status}). The page may have changed and its extractor may need fixing.`,
      tags: ['warning'], url: item.url,
    });
  }

  if (ev.outcome.status !== 'ok' || !ev.next) return { alerts, refCents: ref, targetAlerted };
  const newPrice = ev.next.priceCents;

  // Target price. A hidden price (out-of-stock page) changes nothing; above the
  // target re-arms; at or under it alerts once, but only while it can be bought.
  const target = item.target_price_cents;
  let hitTarget = false;
  if (target !== null && newPrice !== null) {
    if (newPrice > target) targetAlerted = 0;
    else if (!targetAlerted && ev.next.stock !== 'out_of_stock') { hitTarget = true; targetAlerted = 1; }
  }

  if (ev.baseline) {
    if (hitTarget) alerts.push(targetAlert(item, newPrice!, `${item.id}:target:${target}:${ev.historyId ?? item.last_ok_at}`, ctx.note ? [ctx.note] : []));
    return { alerts, refCents: newPrice ?? ref, targetAlerted };
  }

  // The last price we knew, even if the previous check hid it (out of stock).
  const oldPrice = ev.prev?.priceCents ?? before.price_cents;

  if (ev.historyId !== undefined && newPrice !== null && oldPrice !== null) {
    ref ??= oldPrice;
    const threshold = item.drop_threshold_pct ?? cfg.DEFAULT_DROP_THRESHOLD;
    if (newPrice < oldPrice) {
      const change = pct(oldPrice, newPrice);
      const fromRef = pct(ref, newPrice);
      const big = fromRef >= threshold;
      const lines = [`${money(oldPrice)} → ${money(newPrice)} (−${fmtPct(change)}) at ${item.store}${memberTag(item)}`];
      if (big && ref !== oldPrice) lines.push(`Down ${fmtPct(fromRef)} from ${money(ref)}`);
      if (ctx.note) lines.push(ctx.note);
      if (item.was_price_cents && item.was_price_cents > newPrice) lines.push(`Store's "was" price: ${money(item.was_price_cents)}`);
      if (big || item.alert_any_drop) {
        alerts.push({
          kind: big ? 'big_drop' : 'drop', itemId: item.id, dedupeKey: `${item.id}:price:${newPrice}:${ev.historyId}`,
          priority: big ? 'high' : 'default',
          title: `${big ? 'Big price drop' : 'Price drop'}: ${title}`,
          message: lines.join('\n'), tags: big ? ['money_with_wings'] : ['chart_with_downwards_trend'], url: item.url,
        });
      }
      if (big) ref = newPrice;
    } else if (newPrice > ref) {
      ref = newPrice; // price went back up: measure future drops from here
    }
  }

  if (ev.prev?.stock === 'out_of_stock' && ev.next.stock === 'in_stock' && item.alert_back_in_stock && ev.historyId !== undefined) {
    const price = newPrice ?? item.price_cents;
    alerts.push({
      kind: 'back_in_stock', itemId: item.id, dedupeKey: `${item.id}:stock:in_stock:${ev.historyId}`, priority: 'default',
      // Amazon with no featured offer wasn't sold out: it had no price to buy at.
      title: noOffer(ev.before.availability) ? `Buyable again: ${title}` : `Back in stock: ${title}`,
      message: `${item.store}${noOffer(ev.before.availability) ? ' has a featured offer again' : ''}${price !== null ? ` · ${money(price)}` : ''}${oldPrice !== null && price !== null && price !== oldPrice && !noOffer(ev.before.availability) ? ` (was ${money(oldPrice)})` : ''}${item.seller ? ` · sold by ${item.seller}` : ''}`,
      tags: ['package'], url: item.url,
    });
  }

  // One notification per check: the target alert carries the drop / back-in-stock news.
  // (A "broken" alert only comes from failed checks, so here alerts holds drops and stock only.)
  if (hitTarget) {
    const extra = alerts.map((a) => (a.kind === 'back_in_stock' ? 'Back in stock' : `Was ${a.message.split('\n')[0]!.replace(/ at .*$/, '')}`));
    if (ctx.note) extra.push(ctx.note);
    alerts.length = 0;
    alerts.push(targetAlert(item, newPrice!, `${item.id}:target:${target}:${ev.historyId ?? item.last_ok_at}`, extra));
  }
  return { alerts, refCents: ref, targetAlerted };
}

/**
 * "Boxing Day sales: not its lowest, $189 on 3 Nov": the sale on at this
 * listing's store, and, when pricewatch has seen it cheaper (even if it's the
 * lowest in 30 days), the lowest and when. Null outside a sale.
 */
export function saleLine(repo: Repo, ev: CheckEvent, cfg: Config): string | null {
  const now = new Date(lastReadAt(ev.item) ?? Date.now());
  const sale = salesOn(ev.item.domain, now, cfg)[0];
  if (!sale) return null;
  const price = ev.item.price_cents;
  if (price === null) return sale.name;
  const prior = repo.history(ev.item.id).filter((h) => h.price_cents !== null && h.id !== ev.historyId);
  const low = prior.reduce<typeof prior[number] | null>((m, h) => (!m || h.price_cents! < m.price_cents! ? h : m), null);
  if (!low || low.price_cents! >= price) return sale.name;
  const d = partsIn(new Date(low.observed_at), cfg.TIMEZONE);
  return `${sale.name}: not its lowest, ${money(low.price_cents!)} on ${d.d} ${MONTHS_SHORT[d.m - 1]}`;
}
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** " (member price)" where your price at this listing is the store's member price. */
const memberTag = (item: ItemRow) => (item.member_applied ? ' (member price)' : '');

/** "At your target" alert: price, target, plus any lines from the alerts it replaces. */
export function targetAlert(item: ItemRow, price: number, dedupeKey: string, extra: string[]): Alert {
  const lines = [`${money(price)} at ${item.store}${memberTag(item)} (your target: ${money(item.target_price_cents!)})`, ...extra];
  if (item.was_price_cents && item.was_price_cents > price) lines.push(`Store's "was" price: ${money(item.was_price_cents)}`);
  return {
    kind: 'target', itemId: item.id, dedupeKey, priority: 'high',
    title: `At your target price: ${short(item.title)}`, message: lines.join('\n'), tags: ['dart'], url: item.url,
  };
}

export type Sender = (a: Alert) => Promise<void>;

/** Publish to ntfy with its JSON API. The server reaches ntfy on the Compose network. */
export function ntfySender(cfg: Config): Sender {
  return async (a) => {
    const res = await fetch(cfg.NTFY_URL.replace(/\/$/, '') + '/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: cfg.NTFY_TOPIC, title: a.title, message: a.message, priority: PRIORITY_NUM[a.priority], tags: a.tags,
        ...(a.url && { click: a.url, actions: [{ action: 'view', label: a.kind === 'found' ? 'Open results' : a.itemId === null ? 'Open pricewatch' : 'Open product', url: a.url, clear: true }] }),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`ntfy HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  };
}

export class Alerter {
  private readonly repo: Repo;
  private readonly cfg: Config;
  private readonly send: Sender;
  private readonly log: { warn: (o: object, m: string) => void; info: (o: object, m: string) => void };

  /** True: hold "broken" alerts (the watchdog says pricewatch itself is unwell). */
  private holdBroken: () => Promise<boolean> = async () => false;

  constructor(repo: Repo, cfg: Config, send: Sender, log: Alerter['log']) {
    this.repo = repo; this.cfg = cfg; this.send = send; this.log = log;
  }

  setHoldBroken(fn: () => Promise<boolean>) { this.holdBroken = fn; }

  /** Handle one check: store the new reference price, log alerts (deduped), then deliver. */
  async onCheck(ev: CheckEvent): Promise<Alert[]> {
    // Only a price change can be "lowest in N days"; skip the history read otherwise.
    const note = ev.historyId !== undefined && ev.outcome.status === 'ok'
      ? priceStats(this.repo.history(ev.item.id), lastReadAt(ev.item)).note : null;
    const decided = decideAlerts(ev, this.cfg, { note });
    const { refCents, targetAlerted } = decided;
    let alerts = decided.alerts;
    // A price-match hint goes on drop and target alerts as one more line: it
    // never makes or stops an alert, and the dedupe key stays the same.
    // During a sale: name it, and say when the "sale" price isn't its lowest.
    if (alerts.some((a) => PRICE_KINDS.includes(a.kind))) {
      const sale = saleLine(this.repo, ev, this.cfg);
      if (sale) alerts = alerts.map((a) => (PRICE_KINDS.includes(a.kind) ? { ...a, message: `${a.message}\n${sale}` } : a));
    }
    if (alerts.some((a) => PRICE_KINDS.includes(a.kind))) {
      const hint = alertHint(ev.item.id, hintsFor(unflagged(this.repo.itemsInGroup(ev.item.group_id)), new Date(lastReadAt(ev.item) ?? Date.now())));
      if (hint) alerts = alerts.map((a) => (PRICE_KINDS.includes(a.kind) ? { ...a, message: `${a.message}\n${hint}` } : a));
    }
    // Down since you bought it: one alert that carries this check's other news.
    const bought = this.purchaseAlert(ev, alerts);
    if (bought) alerts = [...alerts.filter((a) => !TAKEN_OVER.includes(a.kind)), bought.alert];
    // Held, not sent: broken_alerted stays 0, so the listing's next failed check
    // alerts if it's still failing once pricewatch is well again.
    if (alerts.some((a) => a.kind === 'broken') && await this.holdBroken().catch(() => false)) {
      this.log.info({ item: ev.item.id }, 'broken alert held: pricewatch is unwell');
      alerts = alerts.filter((a) => a.kind !== 'broken');
    }
    if (ev.trigger === 'browse' && alerts.length) {
      // Your browser can see a different price from the server (a member or
      // local-store price): readings would flip back and forth on every visit.
      // A reading while browsing never repeats what this listing was alerted
      // about in the last week.
      const held = alerts.filter((a) => this.repeatsRecent(a));
      if (held.length) this.log.info({ item: ev.item.id, kinds: held.map((a) => a.kind) }, 'browse alert held: alerted recently');
      alerts = alerts.filter((a) => !held.includes(a)).map((a) => ({ ...a, message: `${a.message}\nSeen while you were on the page.` }));
    }
    const fresh = tx(this.repo.db, () => {
      this.repo.db.prepare('UPDATE items SET alert_ref_cents = ?, target_alerted = ? WHERE id = ?').run(refCents, targetAlerted, ev.item.id);
      // Only once it's really going out (never held): a later check at this price would otherwise stay quiet.
      if (bought && alerts.some((a) => a.dedupeKey === bought.alert.dedupeKey)) this.repo.setPurchaseAlerted(bought.purchaseId, bought.cents);
      if (alerts.some((a) => a.kind === 'broken')) this.repo.db.prepare('UPDATE items SET broken_alerted = 1 WHERE id = ?').run(ev.item.id);
      return alerts.filter((a) => this.insert(a));
    });
    for (const a of fresh) await this.deliver(a);
    return fresh;
  }

  /**
   * "Down $39 since you bought it": the listing's latest purchase, a price
   * under what was paid and under the last one alerted, in stock (you'd buy
   * it again), while its window is watched. Not for a store that takes no
   * change-of-mind returns (the ordinary drop alert still goes). High priority
   * only when a return (or a price guarantee) could get the drop back.
   */
  private purchaseAlert(ev: CheckEvent, others: Alert[]): { alert: Alert; purchaseId: number; cents: number } | null {
    if (ev.outcome.status !== 'ok' || !ev.next || ev.next.priceCents === null || ev.next.stock !== 'in_stock') return null;
    const p = this.repo.latestPurchase(ev.item.id);
    if (!p) return null;
    const nowCents = ev.next.priceCents;
    if (nowCents >= Math.min(p.price_cents, p.alerted_cents ?? p.price_cents)) return null;
    const w = JSON.parse(p.window) as PurchaseWindow;
    const at = new Date(lastReadAt(ev.item) ?? Date.now());
    const today = localDate(partsIn(at, this.cfg.TIMEZONE));
    if (w.kind === 'none' || !w.watchUntil || today > w.watchUntil || today < p.bought_on) return null;
    const item = ev.item;
    const elsewhere = unflagged(this.repo.itemsInGroup(item.group_id))
      .filter((o) => o.id !== item.id && !o.paused && o.stock === 'in_stock' && o.price_cents !== null && o.price_cents < nowCents)
      .filter((o) => { const r = lastReadAt(o); return !!r && at.getTime() - Date.parse(r) <= FRESH_DAYS * 86_400_000; })
      .sort((a, b) => a.price_cents! - b.price_cents!).map((o) => ({ store: o.store, priceCents: o.price_cents! }));
    const lines = purchaseDropLines({ item, paidCents: p.price_cents, boughtOn: p.bought_on, nowCents, window: w, today, elsewhere });
    for (const a of others) {
      if (a.kind === 'back_in_stock') lines.push('Back in stock.');
      if (a.kind === 'target') lines.push(`At or under your target price (${money(item.target_price_cents!)}).`);
    }
    const recover = canRecover(w, today) || (!!w.guarantee && today <= w.guarantee.until);
    return {
      purchaseId: p.id, cents: nowCents,
      alert: {
        kind: 'bought_drop', itemId: item.id, dedupeKey: `${item.id}:bought:${p.id}:${nowCents}`, priority: recover ? 'high' : 'default',
        title: `Down ${money(p.price_cents - nowCents)} since you bought it: ${short(item.title)}`, message: lines.join('\n'), tags: ['moneybag'], url: item.url,
      },
    };
  }

  /** Was this listing alerted about the same thing in the last week? (Drops: to this price or lower.) */
  private repeatsRecent(a: Alert, now = new Date()): boolean {
    if (a.itemId === null) return false;
    const since = new Date(now.getTime() - REPEAT_WINDOW_MS).toISOString();
    const rows = this.repo.db.prepare("SELECT kind, dedupe_key FROM alert_log WHERE item_id = ? AND sent_at >= ? AND kind IN ('drop', 'big_drop', 'back_in_stock', 'target')").all(a.itemId, since) as { kind: string; dedupe_key: string }[];
    if (a.kind === 'drop' || a.kind === 'big_drop') {
      const price = Number(a.dedupeKey.split(':')[2]);
      return rows.some((r) => (r.kind === 'drop' || r.kind === 'big_drop') && Number(r.dedupe_key.split(':')[2]) <= price);
    }
    if (a.kind === 'target') return rows.some((r) => r.kind === 'target' && r.dedupe_key.split(':')[2] === a.dedupeKey.split(':')[2]);
    if (a.kind === 'back_in_stock') return rows.some((r) => r.kind === 'back_in_stock');
    return false;
  }

  /**
   * A target was just set (or changed). If the last server-checked price is
   * already at or under it, and the item can be bought, alert now rather than
   * at the next check. Before the first server check, the baseline decides.
   */
  async onTargetSet(itemId: number): Promise<Alert | null> {
    const item = this.repo.item(itemId);
    if (!item || item.target_price_cents === null || !item.baseline_at || item.price_cents === null) return null;
    if (item.price_cents > item.target_price_cents || item.stock === 'out_of_stock' || item.target_alerted) return null;
    const a = targetAlert(item, item.price_cents, `${item.id}:target:${item.target_price_cents}:set:${nowIso()}`, []);
    this.repo.db.prepare('UPDATE items SET target_alerted = 1 WHERE id = ?').run(itemId);
    await this.sendNow(a); // logged even if ntfy is down; redeliver() retries it
    return a;
  }

  /** Send an alert that isn't tied to a check (e.g. the test button). */
  async sendNow(a: Alert): Promise<boolean> {
    if (!this.insert(a)) return false;
    return this.deliver(a);
  }

  /** Retry alerts ntfy didn't accept (up to 5 tries, within a day). */
  async redeliver(now = new Date()) {
    const since = new Date(now.getTime() - 86_400_000).toISOString();
    const rows = this.repo.db.prepare('SELECT * FROM alert_log WHERE delivered = 0 AND attempts < 5 AND sent_at >= ? ORDER BY id').all(since) as any[];
    for (const r of rows) {
      await this.deliver({ kind: r.kind, itemId: r.item_id, dedupeKey: r.dedupe_key, priority: r.priority, title: r.title, message: r.message, tags: JSON.parse(r.tags), url: r.url ?? undefined });
    }
  }

  private insert(a: Alert): boolean {
    const r = this.repo.db.prepare(`INSERT OR IGNORE INTO alert_log (item_id, kind, dedupe_key, priority, priority_num, title, message, tags, url, sent_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(a.itemId, a.kind, a.dedupeKey, a.priority, PRIORITY_NUM[a.priority], a.title, a.message, JSON.stringify(a.tags), a.url ?? null, nowIso());
    return r.changes > 0;
  }

  private async deliver(a: Alert): Promise<boolean> {
    try {
      await this.send(a);
      this.repo.db.prepare('UPDATE alert_log SET delivered = 1, error = NULL, attempts = attempts + 1 WHERE dedupe_key = ?').run(a.dedupeKey);
      this.log.info({ kind: a.kind, item: a.itemId, title: a.title }, 'alert sent');
      return true;
    } catch (e) {
      const msg = (e as Error).message;
      this.repo.db.prepare('UPDATE alert_log SET error = ?, attempts = attempts + 1 WHERE dedupe_key = ?').run(msg, a.dedupeKey);
      this.log.warn({ kind: a.kind, item: a.itemId, err: msg }, 'alert delivery failed; will retry');
      return false;
    }
  }
}

export const testAlert = (): Alert => ({
  kind: 'test', itemId: null, dedupeKey: `test:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`, priority: 'default',
  title: 'pricewatch test', message: 'Alerts from your pricewatch server reach this device.', tags: ['bell'],
});

