// The after-sale report (Round 8, phase 33): once a sale's general window has
// ended, how each listing did, from its price history. Built at 18:00 local
// the day after (or within 3 days, if the server was down), stored per sale
// and year so it never changes later, with one alert if anything dropped.
import { formatCents } from '@pricewatch/shared';
import type { Config } from './config.ts';
import type { ItemRow, Repo } from './repo.ts';
import type { Alert } from './alerts.ts';
import { localDate, partsIn } from './backups.ts';
import { SALES, windowFor, type SaleDef } from './sales.ts';
import { unflagged } from './identity.ts';

const DAY = 86_400_000;
const SEND_AT_MIN = 18 * 60;
const CATCH_UP_DAYS = 3;
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export type Verdict = 'new_low' | 'matched_low' | 'dropped' | 'no_change' | 'went_up' | 'added';
export const VERDICT_ORDER: Verdict[] = ['new_low', 'matched_low', 'dropped', 'went_up', 'no_change', 'added'];

export interface ReportLine {
  itemId: number; groupId: number; name: string; store: string;
  /** Last reading before the sale's first day (null: added during the sale). */
  beforeCents: number | null;
  /** Lowest during the sale (the price in effect counts) and the local date first seen at it. */
  lowCents: number; lowOn: string;
  /** Lowest seen before the sale, for "new low". */
  priorLowCents: number | null;
  nowCents: number | null;
  verdict: Verdict;
  cheaperNow: boolean;
  member: boolean;
  /** The store's own dates run longer and it's still on: its last day. */
  stillOnUntil: string | null;
}
export interface SaleReport {
  key: string; id: string; name: string; year: number; start: string; end: string; builtAt: string;
  counts: Record<Verdict, number>;
  lines: ReportLine[];
}

const keyOf = (id: string, year: number) => `${id}-${year}`;
const SETTING = (key: string) => `sale_report:${key}`;

/** How each listing at the sale's stores did, from history up to `now`. */
export function buildReport(repo: Repo, cfg: Config, def: SaleDef, year: number, now: Date): SaleReport {
  const tz = cfg.TIMEZONE;
  const general = windowFor(def, year);
  const today = localDate(partsIn(now, tz));
  const bare = (d: string) => d.replace(/^www\./, '');
  const groups = new Map<number, ItemRow[]>();
  for (const it of repo.items()) groups.set(it.group_id, [...(groups.get(it.group_id) ?? []), it]);
  const names = new Map((repo.db.prepare('SELECT id, name FROM groups').all() as { id: number; name: string }[]).map((g) => [g.id, g.name]));
  const lines: ReportLine[] = [];
  for (const its of groups.values()) for (const it of unflagged(its)) {
    if (it.paused || (def.domains && !def.domains.includes(bare(it.domain)))) continue;
    const w = windowFor(def, year, it.domain);
    const hist = repo.history(it.id).filter((h) => h.price_cents !== null).map((h) => ({ on: localDate(partsIn(new Date(h.observed_at), tz)), cents: h.price_cents! }));
    const before = hist.filter((h) => h.on < w.start);
    const during = hist.filter((h) => h.on >= w.start && h.on <= w.end);
    const last = before.at(-1) ?? null;
    // The price in effect when the sale began counts as a price during it.
    const seen = [...(last ? [{ on: w.start, cents: last.cents }] : []), ...during];
    if (!seen.length) continue; // nothing known about it during the sale
    const low = seen.reduce((m, h) => (h.cents < m.cents ? h : m));
    const priorLow = before.length ? Math.min(...before.map((h) => h.cents)) : null;
    const high = Math.max(...seen.map((h) => h.cents));
    const verdict: Verdict = !last ? 'added'
      : low.cents < priorLow! ? 'new_low'
      : low.cents < last.cents && low.cents === priorLow ? 'matched_low'
      : low.cents < last.cents ? 'dropped'
      : high > last.cents ? 'went_up' : 'no_change';
    lines.push({
      itemId: it.id, groupId: it.group_id, name: names.get(it.group_id) ?? it.title, store: it.store,
      beforeCents: last?.cents ?? null, lowCents: low.cents, lowOn: low.on, priorLowCents: priorLow, nowCents: it.price_cents,
      verdict, cheaperNow: it.price_cents !== null && it.price_cents < low.cents, member: !!it.member_applied,
      stillOnUntil: w.end > general.end && today <= w.end ? w.end : null,
    });
  }
  const pct = (l: ReportLine) => (l.beforeCents ? 1 - l.lowCents / l.beforeCents : 0);
  lines.sort((a, b) => VERDICT_ORDER.indexOf(a.verdict) - VERDICT_ORDER.indexOf(b.verdict) || pct(b) - pct(a) || a.name.localeCompare(b.name));
  const counts = Object.fromEntries(VERDICT_ORDER.map((v) => [v, lines.filter((l) => l.verdict === v).length])) as Record<Verdict, number>;
  return { key: keyOf(def.id, year), id: def.id, name: def.name, year, start: general.start, end: general.end, builtAt: now.toISOString(), counts, lines };
}

export function savedReports(repo: Repo): SaleReport[] {
  return (repo.db.prepare("SELECT value FROM settings WHERE key LIKE 'sale_report:%'").all() as { value: string }[])
    .map((r) => JSON.parse(r.value) as SaleReport).sort((a, b) => b.end.localeCompare(a.end));
}
export function savedReport(repo: Repo, key: string): SaleReport | null {
  const r = repo.db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTING(key)) as { value: string } | undefined;
  return r ? (JSON.parse(r.value) as SaleReport) : null;
}

const VERDICT_TEXT: Record<Verdict, string> = { new_low: 'new low', matched_low: 'back to an earlier low', dropped: 'dropped', no_change: 'no change', went_up: 'went up', added: 'added during the sale' };
const PLURAL: Record<Verdict, (n: number) => string> = {
  new_low: (n) => `${n} new low${n === 1 ? '' : 's'}`, matched_low: (n) => `${n} back to earlier lows`, dropped: (n) => `${n} dropped`,
  went_up: (n) => `${n} went up`, no_change: (n) => `${n} no change`, added: (n) => `${n} added during the sale`,
};
const dayText = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-AU', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const short = (t: string, n = 50) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

/** The alert, or null when nothing dropped. */
export function reportAlertText(r: SaleReport): { title: string; message: string } | null {
  const down = r.lines.filter((l) => ['new_low', 'matched_low', 'dropped'].includes(l.verdict));
  if (!down.length) return null;
  const summary = VERDICT_ORDER.filter((v) => r.counts[v]).map((v) => PLURAL[v](r.counts[v])).join(', ');
  const lines = [`${summary}.`, ...down.slice(0, 3).map((l) =>
    `${short(l.name)} at ${l.store}: ${formatCents(l.beforeCents!)} → ${formatCents(l.lowCents)} on ${dayText(l.lowOn)} (${VERDICT_TEXT[l.verdict]})${l.member ? ' (member price)' : ''}${l.cheaperNow ? `, ${formatCents(l.nowCents!)} now` : ''}`)];
  return { title: `${r.name} ${r.year}: how it went`, message: lines.join('\n') };
}

export class SaleReports {
  private readonly repo: Repo;
  private readonly cfg: Config;
  private readonly send: (a: Alert) => Promise<unknown>;
  private readonly log: { info: (o: object, m: string) => void };
  constructor(repo: Repo, cfg: Config, send: (a: Alert) => Promise<unknown>, log: { info: (o: object, m: string) => void }) {
    this.repo = repo; this.cfg = cfg; this.send = send; this.log = log;
  }

  /** Called every minute: builds and stores any report due, and alerts. Returns the reports built. */
  async tick(now = new Date()): Promise<SaleReport[]> {
    if (this.cfg.SALES === 'off') return [];
    const p = partsIn(now, this.cfg.TIMEZONE);
    const today = localDate(p);
    const out: SaleReport[] = [];
    for (const def of SALES) for (const year of [p.y - 1, p.y]) {
      const due = addDays(windowFor(def, year).end, 1);
      if (today < due || today > addDays(due, CATCH_UP_DAYS) || (today === due && p.hh * 60 + p.mm < SEND_AT_MIN)) continue;
      const key = keyOf(def.id, year);
      if (savedReport(this.repo, key)) continue;
      const r = buildReport(this.repo, this.cfg, def, year, now);
      this.repo.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(SETTING(key), JSON.stringify(r));
      this.log.info({ report: key, lines: r.lines.length }, 'after-sale report built');
      out.push(r);
      const text = reportAlertText(r);
      if (!text) continue;
      const base = this.cfg.PUBLIC_URL?.replace(/\/+$/, '');
      await this.send({ kind: 'sale_report', itemId: null, dedupeKey: `sale_report:${key}`, priority: 'default', ...text, tags: ['bar_chart'], url: base ? `${base}/#/sale/${key}` : undefined });
    }
    return out;
  }
}
