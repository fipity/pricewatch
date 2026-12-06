// The "find at other stores" job: searches the chosen stores one page load at a
// time through the scheduler's per-domain slots, confirms likely matches by
// opening their product pages, keeps what it found in the database, and sends
// one ntfy alert at the end. It only suggests: nothing is tracked until the
// user ticks results (track()).
// Listings that may be a different item don't shape the search (terms, model numbers, reference price).
import { unflagged, wouldConflict } from './identity.ts';
import { contentsSize, type ProductData, type SearchResult } from '@pricewatch/shared';
import { nowIso, tx } from './db.ts';
import type { Config } from './config.ts';
import type { ItemRow, Repo } from './repo.ts';
import type { Alert, Alerter } from './alerts.ts';
import type { CheckFn, SearchFn } from './checker/types.ts';
import {
  defaultStores, optedOut, estimateSeconds, expectedLoads, timingOf, foundText, judge, MAX_OPENS_PER_STORE, OPENS_PER_QUERY, profileOf, queriesFor, searchable, searchableById,
  sections, storesOf, toOpen, type Flag, type Profile, type Query,
} from './find.ts';
import { normaliseUrl } from './urls.ts';

export type Acquire = (domain: string) => (() => void) | null;
type Log = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; error: (o: object, m: string) => void };

export interface FinderDeps {
  repo: Repo; cfg: Config; acquire: Acquire; search: SearchFn; check: CheckFn; alerter: () => Alerter; log: Log;
  /** How long to wait when every store's domain is busy or in its gap. */
  pollMs?: number;
}

interface RunRow { id: number; group_id: number; status: string; created_at: string; started_at: string | null; finished_at: string | null; auto: number }
interface StoreRow { run_id: number; store_id: string; store: string; status: string; query_kind: string | null; query: string | null; searches: number; opened: number; error: string | null }
interface ResultRow {
  id: number; run_id: number; store_id: string; store: string; url: string; title: string; price_cents: number | null; was_price_cents: number | null;
  stock: string; currency: string | null; image_url: string | null; gtin: string | null; mpn: string | null; sku: string | null; brand: string | null;
  match: string; reason: string; score: number; flags: string; item_id: number | null;
}

/** One store's progress inside a running find. */
interface Task {
  storeId: string; store: string; domain: string; queries: Query[]; qi: number;
  /** Search results waiting to be opened. */
  pending: (SearchResult & { score: number })[];
  opened: number; found: boolean;
}

const SETTING_OFF = 'find.off';

export class Finder {
  private readonly repo: Repo;
  private readonly cfg: Config;
  private readonly acquire: Acquire;
  private readonly search: SearchFn;
  private readonly check: CheckFn;
  private readonly alerter: () => Alerter;
  private readonly log: Log;
  private readonly pollMs: number;
  private loop?: Promise<void>;
  private stopping = false;

  constructor(d: FinderDeps) {
    this.repo = d.repo; this.cfg = d.cfg; this.acquire = d.acquire; this.search = d.search; this.check = d.check;
    this.alerter = d.alerter; this.log = d.log; this.pollMs = d.pollMs ?? 1000;
  }

  private get db() { return this.repo.db; }

  // ---------- starting, stopping ----------

  /** Stores to offer for a product: sections, which are ticked, which it's already at. */
  storeChoices(groupId: number) {
    const items = this.repo.itemsInGroup(groupId);
    const group = this.repo.group(groupId);
    const profile = group ? profileOf(group, unflagged(items)) : undefined;
    const inGroup = storesOf(items);
    const ticked = new Set(defaultStores(inGroup, this.off()));
    return sections().map((s) => ({
      id: s.id, label: s.label, optIn: !!s.optIn,
      alsoFor: (s.alsoFor ?? []).map((id) => searchableById(id)?.store).filter((n): n is string => !!n),
      stores: s.stores.map((id) => ({
        id, name: searchableById(id)!.store, inGroup: inGroup.has(id), checked: ticked.has(id),
        /** Page loads this store is expected to take, for the time estimate. */
        loads: expectedLoads(profile ? queriesFor(profile, searchableById(id)!).length : 1),
      })),
    }));
  }

  /** What the dashboard needs to estimate a find's time from the stores ticked (same formula as `estimateSeconds`). */
  get timing() { return timingOf(this.cfg); }

  /** Seconds left for a queued or running find: what its unfinished stores still need. */
  private eta(groupId: number, stores: StoreRow[]): number {
    const group = this.repo.group(groupId);
    if (!group) return 0;
    const profile = profileOf(group, unflagged(this.repo.itemsInGroup(groupId)));
    const remaining = stores.filter((s) => s.status === 'pending' || s.status === 'searching').map((s) => {
      const ex = searchableById(s.store_id);
      const expected = expectedLoads(ex ? queriesFor(profile, ex).length : 1);
      return Math.max(1, expected - s.searches - s.opened);
    });
    return estimateSeconds(remaining, this.timing);
  }

  /** The stores ticked by default for a product: all searchable ones, minus last time's unticked ones and the ones it's at. */
  defaultStoresFor(groupId: number): string[] {
    return defaultStores(storesOf(this.repo.itemsInGroup(groupId)), this.off());
  }

  /**
   * Queue a find for a product. A find already queued or running for it is
   * returned instead of starting another. Remembers what was left unticked
   * (not for automatic ones: they use what you ticked last).
   */
  start(groupId: number, storeIds: string[], opts: { auto?: boolean } = {}): number {
    const live = this.db.prepare("SELECT id FROM find_runs WHERE group_id = ? AND status IN ('queued', 'running') ORDER BY id DESC LIMIT 1").get(groupId) as { id: number } | undefined;
    if (live) return live.id;
    const all = searchable();
    const ids = [...new Set(storeIds)].filter((id) => all.some((e) => e.id === id));
    if (!ids.length) throw new Error('no searchable stores chosen');
    const inGroup = storesOf(this.repo.itemsInGroup(groupId));
    // Left unticked: only stores offered ticked. Opt-in stores this product didn't tick aren't a choice to remember.
    const optOut = optedOut(inGroup);
    const off = all.map((e) => e.id).filter((id) => !ids.includes(id) && !inGroup.has(id) && !optOut.has(id));
    const id = tx(this.db, () => {
      if (!opts.auto) this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(SETTING_OFF, JSON.stringify(off));
      const r = this.db.prepare('INSERT INTO find_runs (group_id, created_at, auto) VALUES (?, ?, ?)').run(groupId, nowIso(), opts.auto ? 1 : 0);
      const runId = Number(r.lastInsertRowid);
      const ins = this.db.prepare('INSERT INTO find_stores (run_id, store_id, store) VALUES (?, ?, ?)');
      for (const sid of ids) ins.run(runId, sid, searchableById(sid)!.store);
      return runId;
    });
    this.kick();
    return id;
  }

  /** After a restart: runs that were going start again (stores already finished are kept). */
  resume() {
    this.db.exec("UPDATE find_runs SET status = 'queued' WHERE status = 'running'");
    this.db.exec("UPDATE find_stores SET status = 'pending', opened = 0, searches = 0 WHERE status = 'searching'");
    this.kick();
  }

  cancel(runId: number): boolean {
    const r = this.db.prepare("UPDATE find_runs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status IN ('queued', 'running')").run(nowIso(), runId);
    return r.changes > 0;
  }

  /** Wait for the queue to empty (tests), or for the current page load to end (shutdown). */
  async idle() { while (this.loop) await this.loop; }
  async stop() { this.stopping = true; await this.loop; }

  private kick() {
    if (this.loop || this.stopping) return;
    // Cleared in .finally, which always runs later than this assignment (an
    // async function with nothing to do would finish before it).
    this.loop = this.drain().finally(() => {
      this.loop = undefined;
      // A find queued while the loop was finishing.
      if (!this.stopping && this.nextRun()) this.kick();
    });
  }

  private async drain() {
    try {
      for (let run = this.nextRun(); run && !this.stopping; run = this.nextRun()) await this.runOne(run);
    } catch (e) {
      this.log.error({ err: e }, 'find loop crashed');
    }
  }

  private nextRun(): RunRow | undefined {
    return this.db.prepare("SELECT * FROM find_runs WHERE status = 'queued' ORDER BY id LIMIT 1").get() as unknown as RunRow | undefined;
  }

  private off(): Set<string> {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTING_OFF) as { value: string } | undefined;
    try { return new Set(r ? JSON.parse(r.value) as string[] : []); } catch { return new Set(); }
  }

  private status(runId: number) {
    return (this.db.prepare('SELECT status FROM find_runs WHERE id = ?').get(runId) as { status: string } | undefined)?.status;
  }

  // ---------- running one find ----------

  private async runOne(run: RunRow) {
    const group = this.repo.group(run.group_id);
    if (!group) return;
    this.db.prepare("UPDATE find_runs SET status = 'running', started_at = COALESCE(started_at, ?) WHERE id = ?").run(nowIso(), run.id);
    const items = this.repo.itemsInGroup(group.id);
    const profile = profileOf(group, unflagged(items));
    const own = new Set(items.map((i) => i.url));
    const rows = this.db.prepare("SELECT * FROM find_stores WHERE run_id = ? AND status = 'pending' ORDER BY rowid").all(run.id) as unknown as StoreRow[];
    const tasks: Task[] = rows.flatMap((r) => {
      const ex = searchableById(r.store_id);
      if (!ex) { this.finishStore(run.id, r.store_id, 'failed', 'this store can no longer be searched'); return []; }
      return [{ storeId: r.store_id, store: r.store, domain: new URL(ex.search!.url('x')).hostname.replace(/^www\./, ''), queries: queriesFor(profile, ex), qi: 0, pending: [], opened: 0, found: false }];
    });
    this.log.info({ run: run.id, group: group.id, stores: tasks.length, queries: tasks[0]?.queries }, 'find started');

    let turn = 0;
    while (tasks.length && !this.stopping) {
      const s = this.status(run.id);
      if (s !== 'running') { this.log.info({ run: run.id, status: s ?? 'deleted' }, 'find stopped'); return; }
      // Round robin, so one store's gap overlaps the next store's page load.
      let picked = -1, release: (() => void) | null = null;
      for (let k = 0; k < tasks.length && !release; k++) {
        const i = (turn + k) % tasks.length;
        release = this.acquire(tasks[i]!.domain);
        if (release) picked = i;
      }
      if (!release) { await new Promise((r) => setTimeout(r, this.pollMs)); continue; }
      turn = picked + 1;
      const task = tasks[picked]!;
      let finished = false;
      try {
        finished = await this.step(run.id, profile, own, task);
      } catch (e) {
        // A deleted product takes its run with it (foreign key): stop quietly.
        if (!this.status(run.id)) return;
        this.log.error({ err: e, run: run.id, store: task.storeId }, 'find step crashed');
        this.finishStore(run.id, task.storeId, 'failed', (e as Error).message.slice(0, 200));
        finished = true;
      } finally {
        release();
      }
      if (finished) tasks.splice(picked, 1);
    }
    if (this.stopping) return; // resume() picks it up after the restart
    if (this.status(run.id) !== 'running') return;
    this.db.prepare("UPDATE find_runs SET status = 'done', finished_at = ? WHERE id = ?").run(nowIso(), run.id);
    this.log.info({ run: run.id }, 'find done');
    await this.alert(run.id).catch((e) => this.log.error({ err: e, run: run.id }, 'find alert failed'));
  }

  /** One page load for a store: its next search, or the next result to confirm. True when the store is finished. */
  private async step(runId: number, p: Profile, own: Set<string>, t: Task): Promise<boolean> {
    if (t.pending.length) {
      const c = t.pending.shift()!;
      t.opened++;
      this.db.prepare("UPDATE find_stores SET opened = opened + 1 WHERE run_id = ? AND store_id = ?").run(runId, t.storeId);
      const o = await this.check(c.url);
      const prod = o.status === 'ok' ? o.result?.product : undefined;
      // A page that wouldn't open still counts on the search card's word, flagged as unconfirmed.
      const product: Partial<ProductData> = prod ?? { title: c.title, priceCents: c.priceCents, mpn: c.mpn, gtin: c.gtin, stock: 'unknown' };
      this.log.info({ run: runId, store: t.storeId, url: c.url, status: o.status }, 'find open');
      if (this.consider(runId, p, own, t, c.url, product, !!prod)) t.found = true;
      return this.afterOpen(runId, t);
    }

    const q = t.queries[t.qi++];
    if (!q) return this.finishStore(runId, t.storeId, t.found ? 'done' : 'not_found');
    this.db.prepare('UPDATE find_stores SET status = ?, query_kind = ?, query = ?, searches = searches + 1 WHERE run_id = ? AND store_id = ?')
      .run('searching', q.kind, q.q, runId, t.storeId);
    const url = searchableById(t.storeId)!.search!.url(q.q);
    const r = await this.search(url);
    this.log.info({ run: runId, store: t.storeId, query: q.kind, status: r.status, results: r.outcome?.results.length, landed: r.outcome?.landedOnProduct, ms: r.durationMs }, 'find search');
    if (r.status !== 'ok' || !r.outcome) {
      // Blocked or down: later queries would meet the same wall.
      return this.finishStore(runId, t.storeId, 'failed', r.status === 'blocked' ? 'the store blocked the search' : r.error ?? r.status);
    }
    if (r.outcome.landedOnProduct && r.outcome.results[0]) {
      const first = r.outcome.results[0];
      const prod = r.landed?.ok ? r.landed.product : undefined;
      const product: Partial<ProductData> = prod ?? { title: first.title, priceCents: first.priceCents, mpn: first.mpn, gtin: first.gtin, stock: 'unknown' };
      if (!own.has(normaliseUrl(first.url)) && this.consider(runId, p, own, t, first.url, product, !!prod)) t.found = true;
      return t.found || t.qi >= t.queries.length ? this.finishStore(runId, t.storeId, t.found ? 'done' : 'not_found') : false;
    }
    const fresh = r.outcome.results.filter((x) => !own.has(normaliseUrl(x.url)));
    t.pending = toOpen(p, fresh, Math.min(OPENS_PER_QUERY, MAX_OPENS_PER_STORE - t.opened));
    // Nothing worth opening for this query: try the next one, if any.
    if (!t.pending.length && t.qi >= t.queries.length) return this.finishStore(runId, t.storeId, t.found ? 'done' : 'not_found');
    return false;
  }

  private afterOpen(runId: number, t: Task): boolean {
    if (t.pending.length) return false;
    if (t.found || t.qi >= t.queries.length || t.opened >= MAX_OPENS_PER_STORE) return this.finishStore(runId, t.storeId, t.found ? 'done' : 'not_found');
    return false; // nothing matched: the next query gets a go
  }

  /** Judge a listing and keep it if it's the product. True when kept. */
  private consider(runId: number, p: Profile, own: Set<string>, t: Task, href: string, product: Partial<ProductData>, confirmed: boolean): boolean {
    let url = normaliseUrl(href);
    // Prefer the page's canonical address on the same site (search links can carry extra path).
    if (product.canonicalUrl) {
      try { const c = normaliseUrl(product.canonicalUrl); if (new URL(c).hostname === new URL(url).hostname) url = c; } catch { /* keep url */ }
    }
    if (own.has(url)) return false;
    const title = product.title?.trim();
    if (!title) return false;
    const v = judge(p, { title, gtin: product.gtin, mpn: product.mpn, brand: product.brand, priceCents: product.priceCents }, confirmed);
    if (!v) { this.log.info({ run: runId, store: t.storeId, url, title }, 'find: not a match'); return false; }
    const tracked = this.repo.itemByUrl(url);
    this.db.prepare(`INSERT OR IGNORE INTO find_results
      (run_id, store_id, store, url, title, price_cents, was_price_cents, stock, currency, image_url, gtin, mpn, sku, brand, match, reason, score, flags, item_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      runId, t.storeId, t.store, url, title, product.priceCents ?? null, product.wasPriceCents ?? null, product.stock ?? 'unknown',
      product.currency ?? null, product.imageUrl ?? null, product.gtin ?? null, product.mpn ?? null, product.sku ?? null, product.brand ?? null,
      v.match, v.reason, v.score, JSON.stringify(v.flags), tracked?.id ?? null);
    return true;
  }

  private finishStore(runId: number, storeId: string, status: 'done' | 'not_found' | 'failed', error?: string): true {
    this.db.prepare('UPDATE find_stores SET status = ?, error = ? WHERE run_id = ? AND store_id = ?').run(status, error ?? null, runId, storeId);
    return true;
  }

  private async alert(runId: number) {
    const f = this.get(runId);
    if (!f) return;
    const failed = f.stores.filter((s) => s.status === 'failed').map((s) => s.store);
    const searched = f.stores.filter((s) => s.status === 'done' || s.status === 'not_found').length;
    let results = f.results;
    if (f.auto) {
      // An automatic re-search only alerts on news: listings no earlier find of
      // this product turned up (ones you saw and left unticked aren't news).
      const earlier = new Set((this.db.prepare('SELECT r.url FROM find_results r JOIN find_runs f ON f.id = r.run_id WHERE f.group_id = ? AND f.id < ?')
        .all(f.groupId, runId) as { url: string }[]).map((r) => r.url));
      results = results.filter((r) => r.trackedItemId === null && !earlier.has(r.url));
      if (!results.length) { this.log.info({ run: runId, group: f.groupId }, 'automatic find: nothing new, no alert'); return; }
    }
    const found = foundText(f.groupName, results.map((r) => ({ store: r.store, priceCents: r.priceCents, match: r.match as 'strong' | 'possible', flags: r.flags, tracked: r.trackedItemId !== null })), searched, failed);
    let { title, message } = found;
    if (f.auto) {
      const n = new Set(results.map((r) => r.store)).size;
      title = `Found at ${n} more store${n === 1 ? '' : 's'}: ${f.groupName.length > 60 ? f.groupName.slice(0, 57) + '…' : f.groupName}`;
      message = `${message}\nFrom the automatic search every ${this.cfg.FIND_EVERY_DAYS} days.`;
    }
    const base = this.cfg.PUBLIC_URL?.replace(/\/+$/, '');
    const a: Alert = { kind: 'found', itemId: null, dedupeKey: `find:${runId}`, priority: 'default', title, message, tags: ['mag'], url: base ? `${base}/#/find/${runId}` : undefined };
    await this.alerter().sendNow(a);
  }

  // ---------- reading and tracking ----------

  /** A find as the API returns it, or undefined if it doesn't exist (any more). */
  get(runId: number) {
    const run = this.db.prepare('SELECT r.*, g.name AS group_name FROM find_runs r JOIN groups g ON g.id = r.group_id WHERE r.id = ?').get(runId) as unknown as (RunRow & { group_name: string }) | undefined;
    if (!run) return undefined;
    const stores = this.db.prepare('SELECT * FROM find_stores WHERE run_id = ? ORDER BY rowid').all(runId) as unknown as StoreRow[];
    const results = this.db.prepare("SELECT * FROM find_results WHERE run_id = ? ORDER BY match = 'strong' DESC, price_cents IS NULL, price_cents, id").all(runId) as unknown as ResultRow[];
    const groupItems = this.repo.itemsInGroup(run.group_id);
    const groupUrls = new Set(groupItems.map((i) => i.url));
    return {
      id: run.id, groupId: run.group_id, groupName: run.group_name, status: run.status, auto: !!run.auto,
      createdAt: run.created_at, startedAt: run.started_at, finishedAt: run.finished_at,
      progress: { done: stores.filter((s) => !['pending', 'searching'].includes(s.status)).length, total: stores.length },
      /** Rough seconds until it's done (this find's own work; a queued one also waits for the one before it). Null once finished. */
      etaSeconds: run.status === 'queued' || run.status === 'running' ? this.eta(run.group_id, stores) : null,
      stores: stores.map((s) => ({ id: s.store_id, store: s.store, status: s.status, queryKind: s.query_kind, query: s.query, searches: s.searches, opened: s.opened, error: s.error })),
      results: results.map((r) => {
        const tracked = this.repo.itemByUrl(r.url);
        return {
          id: r.id, storeId: r.store_id, store: r.store, url: r.url, title: r.title, priceCents: r.price_cents, wasPriceCents: r.was_price_cents,
          stock: r.stock, currency: r.currency ?? 'AUD', imageUrl: r.image_url, gtin: r.gtin, mpn: r.mpn, brand: r.brand,
          match: r.match, reason: r.reason, score: r.score, flags: JSON.parse(r.flags) as Flag[],
          trackedItemId: tracked?.id ?? null, trackedHere: groupUrls.has(r.url),
          /** What's in the pack, at stores whose titles say (for prices per kg, L or each). */
          size: contentsSize(new URL(r.url).hostname, r.title),
          /** Its barcode or model number disagrees with the product's listings: "WH-1000XM5 here, WH-1000XM6 on the others". */
          conflict: groupUrls.has(r.url) ? null : wouldConflict({ title: r.title, gtin: r.gtin, mpn: r.mpn, url: r.url }, groupItems),
        };
      }),
    };
  }

  /** Latest find for a product, for its card: `found` = stores with listings not tracked yet (as the alert counts them). */
  lastFor(groupId: number) {
    const r = this.db.prepare('SELECT id, status, created_at, finished_at, auto FROM find_runs WHERE group_id = ? ORDER BY id DESC LIMIT 1').get(groupId) as { id: number; status: string; created_at: string; finished_at: string | null; auto: number } | undefined;
    if (!r) return null;
    const n = this.db.prepare('SELECT COUNT(DISTINCT f.store_id) AS n FROM find_results f LEFT JOIN items i ON i.url = f.url WHERE f.run_id = ? AND i.id IS NULL').get(r.id) as { n: number };
    return { id: r.id, status: r.status, createdAt: r.created_at, finishedAt: r.finished_at, found: n.n, auto: !!r.auto };
  }

  /**
   * Track the ticked results: each becomes a listing of the find's product,
   * starting from what its page showed. Already-tracked pages are skipped.
   */
  track(runId: number, resultIds: number[]): { added: ItemRow[]; skipped: number } | undefined {
    const run = this.db.prepare('SELECT * FROM find_runs WHERE id = ?').get(runId) as unknown as RunRow | undefined;
    if (!run || !this.repo.group(run.group_id)) return undefined;
    const added: ItemRow[] = [];
    let skipped = 0;
    for (const id of [...new Set(resultIds)]) {
      const r = this.db.prepare('SELECT * FROM find_results WHERE id = ? AND run_id = ?').get(id, runId) as unknown as ResultRow | undefined;
      if (!r || this.repo.itemByUrl(r.url)) { skipped++; continue; }
      const u = new URL(r.url);
      const item = this.repo.createItem({
        url: r.url, store: r.store, domain: u.hostname.replace(/^www\./, ''), title: r.title, imageUrl: r.image_url, currency: r.currency ?? 'AUD',
        gtin: r.gtin, mpn: r.mpn, sku: r.sku, brand: r.brand, groupId: run.group_id, titleFromPage: true,
        seen: { priceCents: r.price_cents, wasPriceCents: r.was_price_cents, stock: (r.stock as ItemRow['stock']) ?? 'unknown' },
      });
      this.db.prepare('UPDATE find_results SET item_id = ? WHERE id = ?').run(item.id, r.id);
      added.push(item);
    }
    return { added, skipped };
  }
}
