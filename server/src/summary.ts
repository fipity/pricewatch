// The weekly summary: one normal-priority alert (Sunday 18:00 local by
// default) with what's worth knowing from the week, and the same thing on the
// dashboard at #/summary any time. Skipped when there's nothing to say.
import { formatCents } from '@pricewatch/shared';
import type { Config } from './config.ts';
import { lastReadAt, type HistoryRow, type ItemRow, type Repo } from './repo.ts';
import type { Alert } from './alerts.ts';
import type { Health } from './watchdog.ts';
import { priceStats } from './stats.ts';
import { localDate, partsIn, zonedInstant } from './backups.ts';
import { daysUntil, seasonFor, SOON_DAYS } from './seasons.ts';
import { productConflicts } from './identity.ts';
import { addDays, dayText, windowShort, type PurchaseWindow } from './aftersales.ts';

const DAY = 86_400_000;
/** Lines per section in the alert; the page shows them all. */
export const ALERT_LINES = 5;
/** "Lowest since tracking began" says little about a listing tracked for less than this. */
const MIN_TRACKED_DAYS = 14;
const KEY_SENT = 'summary.sent'; // local date of the last weekly summary (sent or skipped)

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type Weekday = typeof WEEKDAYS[number];

export interface Entry {
  itemId: number; groupId: number; name: string; store: string; url: string;
  priceCents: number | null;
  /** Drops: the price at the start of the week (or its first reading this week). */
  fromCents?: number; pct?: number;
  /** "Lowest in 90 days" and the like. */
  note?: string | null;
  /** Failing: why, and the last good reading. */
  error?: string | null; lastOkAt?: string | null; failStreak?: number;
  /** Sales coming up: the listing's season ("Usually cheaper in late November (Black Friday)…"), and days until it starts (≤ 0: on now). */
  season?: string; startsIn?: number; startsOn?: string;
  /** Check these: the listing's own title, and why it may be a different item. */
  title?: string; reason?: string;
  /** Since you bought: what was paid, when, and the returns window ("returns until 2 Jan"). */
  paidCents?: number; boughtOn?: string; returns?: string; endsSoon?: boolean;
}
export interface FindEntry { findId: number; groupId: number; name: string; stores: number; cheapestCents: number | null; cheapestStore: string | null; auto: boolean; finishedAt: string }
export interface Summary {
  from: string; to: string; days: number;
  drops: Entry[]; lows: Entry[]; backInStock: Entry[]; failing: Entry[]; finds: FindEntry[];
  /** Listings whose own history says a sale season starts within SOON_DAYS (or is on now). */
  soon: Entry[];
  /** Listings that may be a different item from the rest of their product (until Separated or marked the same). */
  check: Entry[];
  /** Purchases now cheaper than you paid while drops are watched, or whose returns window ends within a week. */
  bought: Entry[];
  health: { ok: boolean; lines: string[] };
  /** Nothing to say: no alert. */
  empty: boolean;
}

export interface SummaryDeps {
  health?: () => Health | null;
  backup?: () => { enabled: boolean; last: { at: string; file: string } | null; error: { at: string; error: string } | null } | null;
}

const reading = (r: HistoryRow) => r.source === 'server' || r.source === 'browse';
const buyable = (r: { price_cents: number | null; stock: string }) => r.price_cents !== null && r.stock !== 'out_of_stock';
const pctDown = (from: number, to: number) => Math.round(((from - to) / from) * 1000) / 10;

/** What happened in the `days` before `now`. */
export function buildSummary(repo: Repo, cfg: Config, deps: SummaryDeps = {}, now = new Date(), days = 7): Summary {
  const fromMs = now.getTime() - days * DAY;
  const from = new Date(fromMs).toISOString();
  const groups = new Map(repo.groups().map((g) => [g.id, g]));
  const drops: Entry[] = [], lows: Entry[] = [], backInStock: Entry[] = [], failing: Entry[] = [], soon: Entry[] = [], check: Entry[] = [], bought: Entry[] = [];
  const purchases = repo.latestPurchases();
  const today = localDate(partsIn(now, cfg.TIMEZONE));
  const byGroup = new Map<number, ItemRow[]>();
  for (const i of repo.items()) byGroup.set(i.group_id, [...(byGroup.get(i.group_id) ?? []), i]);
  const flags = new Map<number, string>();
  for (const rows of byGroup.values()) for (const [id, f] of productConflicts(rows)) flags.set(id, f.reason);

  for (const it of repo.items()) {
    const name = groups.get(it.group_id)?.name ?? it.title;
    const base = { itemId: it.id, groupId: it.group_id, name, store: it.member_applied ? `${it.store} (member price)` : it.store, url: it.url, priceCents: it.price_cents };
    if (it.paused) continue;
    if (flags.has(it.id)) check.push({ ...base, title: it.title, reason: flags.get(it.id)! });
    const pu = purchases.get(it.id);
    if (pu) {
      const w = JSON.parse(pu.window) as PurchaseWindow;
      const below = buyable(it) && it.price_cents! < pu.price_cents && w.kind !== 'none' && !!w.watchUntil && today <= w.watchUntil && today >= pu.bought_on;
      const endsSoon = !!w.until && w.kind === 'days' && !w.refundsLesser && today <= w.until && w.until <= addDays(today, 7);
      if (below || endsSoon) bought.push({ ...base, paidCents: pu.price_cents, boughtOn: pu.bought_on, returns: windowShort(w, today), endsSoon });
    }

    // Not checking: the server's checks of it fail (browse-only listings aren't checked).
    if (!it.browse_only && it.last_status && it.last_status !== 'ok' && it.fail_streak >= 1) {
      failing.push({ ...base, error: it.last_error ?? it.last_status, lastOkAt: it.last_ok_at, failStreak: it.fail_streak });
    }

    // A sale season coming up, from this listing's own past years.
    const season = seasonFor(repo.history(it.id), cfg.TIMEZONE, now);
    if (season) {
      const startsIn = daysUntil(season, now, cfg.TIMEZONE);
      if (startsIn <= SOON_DAYS) soon.push({ ...base, season: season.text, startsIn, startsOn: season.next.start });
    }

    const rows = repo.history(it.id).filter(reading);
    const read = lastReadAt(it);
    // Prices only count if they were read this week: an old price isn't news.
    if (!rows.length || !read || Date.parse(read) < fromMs || !buyable(it)) continue;

    // Price drop over the week: from the price at its start (or the first reading this week).
    const before = [...rows].reverse().find((r) => Date.parse(r.observed_at) <= fromMs && buyable(r));
    const start = before ?? rows.find((r) => Date.parse(r.observed_at) > fromMs && buyable(r));
    const stats = priceStats(repo.history(it.id), read);
    const note = stats.note && /^Lowest/.test(stats.note) && !(stats.note.startsWith('Lowest since') && stats.trackedDays < MIN_TRACKED_DAYS) && !/^Lowest in 30 days/.test(stats.note) ? stats.note : null;
    if (start && it.price_cents! < start.price_cents!) {
      drops.push({ ...base, fromCents: start.price_cents!, pct: pctDown(start.price_cents!, it.price_cents!), note });
    } else if (note) {
      lows.push({ ...base, note });
    }

    // Back in stock this week (and still in stock).
    if (it.stock === 'in_stock') {
      const came = rows.some((r, i) => i > 0 && Date.parse(r.observed_at) > fromMs && r.stock === 'in_stock' && rows[i - 1]!.stock === 'out_of_stock');
      if (came) backInStock.push(base);
    }
  }
  drops.sort((a, b) => b.pct! - a.pct!);
  soon.sort((a, b) => a.startsIn! - b.startsIn!);

  // Finds that finished this week with listings not tracked yet.
  const runs = repo.db.prepare("SELECT r.id, r.group_id, r.finished_at, r.auto, g.name FROM find_runs r JOIN groups g ON g.id = r.group_id WHERE r.status = 'done' AND r.finished_at >= ? ORDER BY r.finished_at DESC").all(from) as { id: number; group_id: number; finished_at: string; auto: number; name: string }[];
  const finds: FindEntry[] = [];
  for (const r of runs) {
    const res = repo.db.prepare("SELECT f.store, f.price_cents FROM find_results f LEFT JOIN items i ON i.url = f.url WHERE f.run_id = ? AND i.id IS NULL").all(r.id) as { store: string; price_cents: number | null }[];
    if (!res.length) continue;
    const cheapest = res.filter((x) => x.price_cents !== null).sort((a, b) => a.price_cents! - b.price_cents!)[0];
    finds.push({ findId: r.id, groupId: r.group_id, name: r.name, stores: new Set(res.map((x) => x.store)).size, cheapestCents: cheapest?.price_cents ?? null, cheapestStore: cheapest?.store ?? null, auto: !!r.auto, finishedAt: r.finished_at });
  }

  // Health: the watchdog, the last backup, and how the week's checks went.
  const lines: string[] = [];
  let ok = true;
  const h = deps.health?.();
  if (h?.unwell) { ok = false; lines.push(`pricewatch is unwell: ${h.details.join('; ') || h.reasons.join(', ')}`); }
  const b = deps.backup?.();
  if (b?.error) { ok = false; lines.push(`The last backup failed: ${b.error.error}`); }
  const c = repo.db.prepare("SELECT COUNT(*) AS n, SUM(status <> 'ok') AS bad FROM checks WHERE started_at >= ?").get(from) as { n: number; bad: number | null };
  if (ok) {
    const parts = [`${c.n} check${c.n === 1 ? '' : 's'} this week${c.bad ? ` (${c.bad} failed)` : ''}`];
    if (b?.enabled && b.last) parts.push(`last backup ${new Date(b.last.at).toLocaleString('en-AU', { timeZone: cfg.TIMEZONE, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`);
    lines.push(`All well: ${parts.join(', ')}.`);
  }

  const empty = !drops.length && !lows.length && !backInStock.length && !failing.length && !finds.length && !soon.length && !check.length && !bought.length && ok;
  return { from, to: now.toISOString(), days, drops, lows, backInStock, failing, finds, soon, check, bought, health: { ok, lines }, empty };
}

/** "last worked 3 days ago", "last worked today", "never worked". */
export const lastWorked = (iso: string | null | undefined, now: Date) => {
  if (!iso) return 'never worked';
  const d = Math.floor((now.getTime() - Date.parse(iso)) / DAY);
  return d < 1 ? 'last worked today' : `last worked ${d} day${d === 1 ? '' : 's'} ago`;
};
/** "on now", "from Mon 23 Nov". */
export const startsText = (days: number, date: string) => (days <= 0 ? 'on now' : `from ${new Date(`${date}T00:00:00Z`).toLocaleDateString('en-AU', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })}`);
const money = (c: number | null | undefined) => (c === null || c === undefined ? '–' : formatCents(c));
const short = (t: string, n = 60) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

/** The alert: a title that counts what's in it, and short sections. */
export function summaryText(s: Summary, now = new Date()): { title: string; message: string } {
  const counts: string[] = [];
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  if (s.drops.length) counts.push(n(s.drops.length, 'price drop'));
  if (s.lows.length) counts.push(n(s.lows.length, 'low price', 'low prices'));
  if (s.backInStock.length) counts.push(`${s.backInStock.length} back in stock`);
  if (s.finds.length) counts.push(n(s.finds.length, 'new find'));
  if (s.soon.length) counts.push(n(s.soon.length, 'sale coming up', 'sales coming up'));
  if (s.check.length) counts.push(`${s.check.length} to check`);
  if (s.bought.length) counts.push(`${s.bought.length} since you bought`);
  if (s.failing.length) counts.push(`${s.failing.length} not checking`);
  if (!s.health.ok) counts.push('needs a look');
  const title = counts.length ? `Your week: ${counts.join(', ')}` : 'Your week in pricewatch';

  const out: string[] = [];
  const section = <T>(head: string, list: T[], line: (x: T) => string) => {
    if (!list.length) return;
    out.push(head, ...list.slice(0, ALERT_LINES).map((x) => `• ${line(x)}`));
    if (list.length > ALERT_LINES) out.push(`• …and ${list.length - ALERT_LINES} more`);
  };
  section('Price drops', s.drops, (e) => `${short(e.name)} at ${e.store}: ${money(e.fromCents)} → ${money(e.priceCents)} (−${e.pct}%)${e.note ? `, ${e.note.toLowerCase()}` : ''}`);
  section('At a low', s.lows, (e) => `${short(e.name)} at ${e.store}: ${money(e.priceCents)}, ${e.note!.toLowerCase()}`);
  section('Back in stock', s.backInStock, (e) => `${short(e.name)} at ${e.store}: ${money(e.priceCents)}`);
  section('Found at other stores', s.finds, (f) => `${short(f.name)}: ${n(f.stores, 'store')}${f.cheapestCents !== null ? `, from ${money(f.cheapestCents)} at ${f.cheapestStore}` : ''}`);
  section('Sales coming up', s.soon, (e) => `${short(e.name)} at ${e.store}: ${e.season!.replace(/^Usually/, 'usually').replace(/^Cheapest/, 'cheapest')} (${startsText(e.startsIn!, e.startsOn!)})`);
  section('Since you bought', s.bought, (e) => `${short(e.name)} at ${e.store}: ${e.priceCents !== null ? `${money(e.priceCents)} now, ` : ''}paid ${money(e.paidCents!)} on ${dayText(e.boughtOn!)} · ${e.returns}`);
  section('Check these: maybe a different item', s.check, (e) => `${short(e.title!)} at ${e.store}: ${e.reason}`);
  section('Not checking', s.failing, (e) => `${short(e.name)} at ${e.store}: ${e.error ?? 'failing'} (${lastWorked(e.lastOkAt, now)})`);
  out.push(...s.health.lines);
  return { title, message: out.join('\n') };
}

/** Weekday in a time zone: 'sun'…'sat'. */
export function weekdayIn(t: Date, tz: string): Weekday {
  const w = new Intl.DateTimeFormat('en-AU', { timeZone: tz, weekday: 'short' }).format(t).toLowerCase().slice(0, 3);
  return WEEKDAYS.find((d) => d === w)!;
}

export class WeeklySummary {
  private readonly repo: Repo;
  private readonly cfg: Config;
  private readonly deps: SummaryDeps;
  private readonly send: (a: Alert) => Promise<unknown>;
  private readonly log: { info: (o: object, m: string) => void };

  constructor(repo: Repo, cfg: Config, deps: SummaryDeps, send: (a: Alert) => Promise<unknown>, log: WeeklySummary['log']) {
    this.repo = repo; this.cfg = cfg; this.deps = deps; this.send = send; this.log = log;
  }

  private get time() { const [h, m] = this.cfg.SUMMARY_TIME.split(':').map(Number); return { h: h!, m: m! }; }

  /**
   * Called every minute: on SUMMARY_DAY at or after SUMMARY_TIME (local), once
   * that day, build the summary and send it, unless there's nothing to say.
   * (A server that was off at 18:00 sends it when it's next up that day.)
   */
  async tick(now = new Date()): Promise<Alert | null> {
    if (this.cfg.SUMMARY === 'off') return null;
    const tz = this.cfg.TIMEZONE;
    const p = partsIn(now, tz);
    const { h, m } = this.time;
    if (weekdayIn(now, tz) !== this.cfg.SUMMARY_DAY || p.hh * 60 + p.mm < h * 60 + m) return null;
    const today = localDate(p);
    if (this.get() === today) return null;
    this.repo.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY_SENT, today);
    const s = buildSummary(this.repo, this.cfg, this.deps, now);
    if (s.empty) { this.log.info({ day: today }, 'weekly summary: nothing to say, not sent'); return null; }
    const { title, message } = summaryText(s, now);
    const base = this.cfg.PUBLIC_URL?.replace(/\/+$/, '');
    const a: Alert = { kind: 'summary', itemId: null, dedupeKey: `summary:${today}`, priority: 'default', title, message, tags: ['spiral_calendar'], url: base ? `${base}/#/summary` : undefined };
    await this.send(a);
    this.log.info({ day: today, title }, 'weekly summary sent');
    return a;
  }

  private get(): string | null {
    return (this.repo.db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY_SENT) as { value: string } | undefined)?.value ?? null;
  }

  /** When the next one is due (null: off). */
  nextAt(now = new Date()): string | null {
    if (this.cfg.SUMMARY === 'off') return null;
    const tz = this.cfg.TIMEZONE;
    const { h, m } = this.time;
    const sent = this.get();
    for (let i = 0; i < 8; i++) {
      const p = partsIn(new Date(now.getTime() + i * DAY), tz);
      const at = zonedInstant(p.y, p.m, p.d, h, m, tz);
      if (weekdayIn(at, tz) !== this.cfg.SUMMARY_DAY || sent === localDate(p)) continue;
      return (at > now ? at : now).toISOString();
    }
    return null;
  }

  schedule(now = new Date()) {
    return { on: this.cfg.SUMMARY === 'on', day: this.cfg.SUMMARY_DAY, time: this.cfg.SUMMARY_TIME, timeZone: this.cfg.TIMEZONE, nextAt: this.nextAt(now) };
  }
}
