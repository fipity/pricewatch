// The sale-start alert (phase 32): once per sale, only when something you track
// has already dropped since just before the sale. Sent at 18:00 local (or when
// the server is next up after it), on the first day of the sale with a drop;
// on a day with none, nothing is sent and it's tried again the next day.
import { formatCents } from '@pricewatch/shared';
import type { Config } from './config.ts';
import type { Repo } from './repo.ts';
import type { Alert } from './alerts.ts';
import { localDate, partsIn } from './backups.ts';
import { salesNow, type SaleWindow } from './sales.ts';

const SEND_AT_MIN = 18 * 60;
const short = (t: string, n = 50) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

export interface SaleDrop { itemId: number; name: string; store: string; beforeCents: number; nowCents: number; pct: number; member: boolean }

/** Listings at the sale's stores that are cheaper now than at their last reading before the sale began. */
export function saleDrops(repo: Repo, sale: SaleWindow & { domains: string[] }, tz: string): SaleDrop[] {
  const items = repo.db.prepare(`SELECT i.id, i.domain, i.store, i.price_cents, i.stock, i.member_applied, g.name FROM items i JOIN groups g ON g.id = i.group_id
    WHERE i.paused = 0 AND i.price_cents IS NOT NULL AND i.stock != 'out_of_stock'`).all() as { id: number; domain: string; store: string; price_cents: number; stock: string; member_applied: number; name: string }[];
  const out: SaleDrop[] = [];
  for (const it of items) {
    if (!sale.domains.includes(it.domain)) continue;
    // The last reading on a local date before the sale's first day.
    const before = repo.history(it.id).filter((h) => h.price_cents !== null && localDate(partsIn(new Date(h.observed_at), tz)) < sale.start).at(-1);
    if (!before || it.price_cents >= before.price_cents!) continue;
    out.push({ itemId: it.id, name: it.name, store: it.store, beforeCents: before.price_cents!, nowCents: it.price_cents,
      pct: Math.round((1 - it.price_cents / before.price_cents!) * 100), member: !!it.member_applied });
  }
  return out.sort((a, b) => b.pct - a.pct);
}

export function saleStartText(sale: SaleWindow, drops: SaleDrop[]): { title: string; message: string } {
  const top = drops[0]!;
  const n = drops.length;
  const lines = [`${n} of your listings ${n === 1 ? 'is' : 'are'} down since the sale began${n > 1 ? `, biggest −${top.pct}% at ${top.store}` : ''}.`];
  for (const d of drops.slice(0, 5)) lines.push(`${short(d.name)} at ${d.store}: ${formatCents(d.beforeCents)} → ${formatCents(d.nowCents)} (−${d.pct}%)${d.member ? ' (member price)' : ''}`);
  if (n > 5) lines.push(`…and ${n - 5} more on the dashboard.`);
  return { title: `${sale.name} have started`, message: lines.join('\n') };
}

export class SaleStart {
  private readonly repo: Repo;
  private readonly cfg: Config;
  private readonly send: (a: Alert) => Promise<unknown>;
  private readonly log: { info: (o: object, m: string) => void };
  constructor(repo: Repo, cfg: Config, send: (a: Alert) => Promise<unknown>, log: { info: (o: object, m: string) => void }) {
    this.repo = repo; this.cfg = cfg; this.send = send; this.log = log;
  }

  private sent(key: string) { return !!this.repo.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(key); }

  /** Called every minute. Returns the alerts sent. */
  async tick(now = new Date()): Promise<Alert[]> {
    const tz = this.cfg.TIMEZONE;
    const p = partsIn(now, tz);
    if (p.hh * 60 + p.mm < SEND_AT_MIN) return [];
    const domains = (this.repo.db.prepare('SELECT DISTINCT domain FROM items WHERE paused = 0').all() as { domain: string }[]).map((r) => r.domain);
    const out: Alert[] = [];
    for (const sale of salesNow(domains, now, this.cfg)) {
      const key = `sale_start:${sale.id}:${sale.year}`;
      const triedKey = `${key}:tried`;
      const today = localDate(p);
      if (this.sent(key)) continue;
      const tried = this.repo.db.prepare('SELECT value FROM settings WHERE key = ?').get(triedKey) as { value: string } | undefined;
      if (tried?.value === today) continue;
      this.repo.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(triedKey, today);
      const drops = saleDrops(this.repo, sale, tz);
      if (!drops.length) { this.log.info({ sale: key }, 'sale start: nothing down yet'); continue; }
      this.repo.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(key, today);
      const { title, message } = saleStartText(sale, drops);
      const base = this.cfg.PUBLIC_URL?.replace(/\/+$/, '');
      const a: Alert = { kind: 'sale_start', itemId: null, dedupeKey: key, priority: 'default', title, message, tags: ['label'], url: base ? `${base}/#/` : undefined };
      await this.send(a);
      this.log.info({ sale: key, drops: drops.length }, 'sale start sent');
      out.push(a);
    }
    return out;
  }
}
