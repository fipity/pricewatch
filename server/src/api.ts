import { timingSafeEqual, createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { z } from 'zod';
import { browseOnlyStore, storeNameFor } from '@pricewatch/shared';
import type { Config } from './config.ts';
import { itemPublic, lastReadAt, type GroupRow, type ItemRow, type PurchaseRow, type Repo } from './repo.ts';
import type { Scheduler } from './scheduler.ts';
import { testAlert, type Alerter } from './alerts.ts';
import { recordCheck, recordObservation } from './record.ts';
import type { CheckOutcome } from './checker/types.ts';
import { suggestGroups } from './match.ts';
import { priceStats, statsLine } from './stats.ts';
import { hintsFor, policiesOut } from './pricematch.ts';
import { dueAt } from './autofind.ts';
import { seasonFor } from './seasons.ts';
import { identitySig, productConflicts, wouldConflict } from './identity.ts';
import { buildSummary, type WeeklySummary } from './summary.ts';
import { normaliseUrl } from './urls.ts';
import { AFTER_POLICIES, NO_LIMIT_WATCH_DAYS, NOT_FOUND_WATCH_DAYS, canRecover, windowFor, windowLine, windowShort, type PurchaseWindow } from './aftersales.ts';
import { localDate, partsIn } from './backups.ts';
import type { Finder } from './finder.ts';
import type { Watchdog } from './watchdog.ts';
import type { Backups } from './backups.ts';
import { getLocation, setLocation, stateOf } from './location.ts';
import { DELIVERY, DELIVERY_CHECKED, deliveryFor, deliveryRule } from './delivery.ts';
import { PROGRAMS, effectivePrice, getMemberships, memberProgramFor, setMemberships } from './members.ts';
import { contentsSize } from '@pricewatch/shared';
import { savedReport, savedReports } from './salereport.ts';
import { getSaleChecking, nextSale, salesNow, salesOn, setSaleChecking } from './sales.ts';
import { CHAINS, STORES, STORES_CHECKED, getChoices, homeStoreFor, setChoice, type Chain } from './homestores.ts';

export const VERSION = '0.1.0';

const stock = z.enum(['in_stock', 'out_of_stock', 'unknown']);
const cents = z.number().int().min(0).max(1e9);
const settings = z.object({
  alertAnyDrop: z.boolean().optional(),
  dropThresholdPct: z.number().min(1).max(90).nullable().optional(),
  alertBackInStock: z.boolean().optional(),
  /** Alert when the price is at or below this; null turns it off. */
  targetPriceCents: cents.min(1).nullable().optional(),
});
const newItem = z.object({
  url: z.string().url().refine((u) => /^https?:/.test(u), 'http(s) URL only'),
  title: z.string().trim().min(1).max(500),
  store: z.string().trim().max(100).optional(),
  priceCents: cents.nullable().optional(),
  wasPriceCents: cents.nullable().optional(),
  stock: stock.optional(),
  currency: z.string().length(3).optional(),
  imageUrl: z.string().url().max(2000).nullable().optional(),
  gtin: z.string().max(20).nullable().optional(),
  mpn: z.string().max(100).nullable().optional(),
  sku: z.string().max(100).nullable().optional(),
  brand: z.string().max(100).nullable().optional(),
  groupId: z.number().int().positive().nullable().optional(),
  settings: settings.optional(),
  /** Default: on for stores that block the server. */
  browseOnly: z.boolean().optional(),
  /** The page's member price, beside priceCents (the price everyone pays). */
  memberPriceCents: cents.nullable().optional(),
  /** The title the page gave (the add form shows it to edit): unchanged, checks keep it current. */
  readTitle: z.string().optional(),
});
const itemPatch = z.object({
  title: z.string().trim().min(1).max(500).optional(),
  groupId: z.number().int().positive().optional(),
  paused: z.boolean().optional(),
  /** Prices only from your visits, no server checks. */
  browseOnly: z.boolean().optional(),
  /** "It's the same product": clears its wrong-product warning (until its barcode or model number changes). */
  identityOk: z.boolean().optional(),
  settings: settings.optional(),
});
const nullStr = (max: number) => z.string().max(max).nullable().optional();
const observation = z.object({
  /** The page you were on: must be this listing's site. */
  url: z.string().url().max(4000),
  priceCents: cents.nullable(),
  wasPriceCents: cents.nullable().optional(),
  stock,
  currency: z.string().length(3).optional(),
  imageUrl: z.string().url().max(2000).nullable().optional(),
  gtin: nullStr(20), mpn: nullStr(100), sku: nullStr(100), brand: nullStr(100),
  /** Amazon's buy box, as the page says it. */
  seller: nullStr(120), shipsFrom: nullStr(120), availability: nullStr(120), marketplace: z.boolean().nullable().optional(),
  /** The page's member price; extensions from 0.14 always send it (null: none). */
  memberPriceCents: cents.nullable().optional(),
});
const idParam = z.object({ id: z.coerce.number().int().positive() });
const rangeQuery = z.object({ days: z.union([z.coerce.number().int().min(1).max(3650), z.literal('all')]).default(30) });

export { normaliseUrl } from './urls.ts';

class HttpError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) { super(message); this.statusCode = statusCode; }
}

/** `scheduler` is a getter so the scheduler can be built with the app's logger. */
export interface Deps { cfg: Config; repo: Repo; scheduler: () => Scheduler; alerter: () => Alerter; finder?: () => Finder; watchdog?: () => Watchdog; backups?: () => Backups; summary?: () => WeeklySummary; logger?: boolean | object }

export function buildApp({ cfg, repo, scheduler: getScheduler, alerter: getAlerter, finder: getFinder, watchdog: getWatchdog, backups: getBackups, summary: getSummary, logger = false }: Deps): FastifyInstance {
  const app = Fastify({ logger: logger as boolean, bodyLimit: 256 * 1024 });
  const keyHash = createHash('sha256').update(cfg.API_KEY).digest();
  const today = () => localDate(partsIn(new Date(), cfg.TIMEZONE));
  /** The listing's latest purchase, as the popup and dashboard show it. */
  const purchaseOut = (p: PurchaseRow | undefined) => {
    if (!p) return null;
    const w = JSON.parse(p.window) as PurchaseWindow, t = today();
    return {
      id: p.id, priceCents: p.price_cents, boughtOn: p.bought_on, kind: w.kind, until: w.until, watchUntil: w.watchUntil,
      /** "returns until 2 Jan" */
      short: windowShort(w, t),
      /** "Officeworks takes change-of-mind returns for 30 days (until 2 Jan): …" */
      line: windowLine(w, t),
      guarantee: w.guarantee ? { text: w.guarantee.text, requires: w.guarantee.requires, claim: w.guarantee.claim, until: w.guarantee.until } : null,
      note: w.note, source: w.source, checked: w.checked,
      /** A return could still get a drop back. */
      returnsOpen: canRecover(w, t),
      /** Price drops below what was paid are still alerted. */
      watching: w.kind !== 'none' && !!w.watchUntil && t <= w.watchUntil,
    };
  };
  const pubBase = (r: ItemRow) => ({ ...itemPublic(r, cfg.DEFAULT_DROP_THRESHOLD), purchase: purchaseOut(repo.latestPurchase(r.id)) });
  /** A listing with its wrong-product warning, judged against the rest of its product. */
  const pub = (r: ItemRow) => withFlag(r, productConflicts(repo.itemsInGroup(r.group_id)));
  const mustItem = (id: number) => { const i = repo.item(id); if (!i) throw new HttpError(404, 'item not found'); return i; };
  const mustGroup = (id: number) => { const g = repo.group(id); if (!g) throw new HttpError(404, 'group not found'); return g; };

  app.addHook('onRequest', async (req: FastifyRequest, reply) => {
    if (!req.url.startsWith('/api/') || req.url === '/api/health') return;
    const header = req.headers.authorization ?? '';
    const given = header.startsWith('Bearer ') ? header.slice(7) : (req.headers['x-api-key'] as string | undefined) ?? '';
    const ok = timingSafeEqual(createHash('sha256').update(given).digest(), keyHash);
    if (!ok) return reply.code(401).send({ error: 'unauthorized', message: 'Missing or wrong API key' });
  });

  // The web dashboard: static files, open like a login page (the data behind it
  // needs the API key). Strict CSP: only this origin's scripts and API; product
  // images come from the stores' CDNs.
  if (existsSync(`${cfg.WEB_DIR}/index.html`)) {
    void app.register(fastifyStatic, { root: cfg.WEB_DIR, prefix: '/', index: 'index.html', wildcard: false });
  }
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/')) return;
    reply.header('Content-Security-Policy', "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'bad_request', message: err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') });
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.statusCode === 404 ? 'not_found' : 'error', message: err.message });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    return reply.code(status).send({ error: 'error', message: status >= 500 ? 'internal error' : (err as Error).message });
  });

  const rangeFrom = (days: number | 'all') => (days === 'all' ? undefined : new Date(Date.now() - days * 86_400_000).toISOString());
  const historyOut = (itemId: number, from?: string) => repo.history(itemId, from).map((h) => ({
    t: h.observed_at, priceCents: h.price_cents, wasPriceCents: h.was_price_cents, stock: h.stock, source: h.source,
  }));
  const statsOut = (r: ItemRow) => {
    const rows = repo.history(r.id);
    const s = priceStats(rows, lastReadAt(r));
    return { ...s, summary: statsLine(s), season: seasonFor(rows, cfg.TIMEZONE) };
  };
  /** A listing as the API returns it, with its wrong-product warning (if any). */
  const withFlag = (r: ItemRow, flags: Map<number, { reason: string; with: number[] }>) => {
    const f = flags.get(r.id);
    return { ...pubBase(r), identity: { flagged: !!f, reason: f?.reason ?? null, with: f?.with ?? [], ok: !!r.identity_ok && r.identity_ok === identitySig(r) }, homeStore: homeStoreOut(r), delivery: deliveryOut(r), member: memberOut(r), size: contentsSize(r.domain, r.title) };
  };
  /** Your member price here, when it's the price shown: the program and the price everyone pays. */
  const memberOut = (r: ItemRow) => {
    if (!r.member_applied) return null;
    return { program: memberProgramFor(getMemberships(repo.db), r.domain)?.name ?? null, publicPriceCents: r.public_price_cents };
  };
  /** Standard delivery for this listing on its own (delivery.ts); free click & collect where its pages say so. */
  const deliveryOut = (r: ItemRow) => {
    const q = deliveryFor(r.domain, r.price_cents, getMemberships(repo.db));
    return q && { ...q, freeCollect: !!deliveryRule(r.domain)?.freeCollect };
  };
  /** Your home store for this listing's chain, and its stock there at the last check (only if read for that store). */
  const homeStoreOut = (r: ItemRow) => {
    const home = homeStoreFor(repo.db, r.domain);
    if (!home) return null;
    let reading: { id?: string; stock?: string; note?: string } | null = null;
    try { reading = r.store_stock ? JSON.parse(r.store_stock) : null; } catch { /* treated as not read */ }
    const fresh = reading?.id === home.id;
    return { name: home.name, stock: fresh ? reading!.stock ?? null : null, note: fresh ? reading!.note ?? null : null };
  };
  const flagsByGroup = () => {
    const by = new Map<number, ItemRow[]>();
    for (const i of repo.items()) by.set(i.group_id, [...(by.get(i.group_id) ?? []), i]);
    const out = new Map<number, { reason: string; with: number[] }>();
    for (const rows of by.values()) for (const [id, f] of productConflicts(rows)) out.set(id, f);
    return out;
  };
  const groupOut = (g: GroupRow) => {
    const rows = repo.itemsInGroup(g.id);
    const flags = productConflicts(rows);
    const items = rows.map((r) => withFlag(r, flags));
    const counted = rows.filter((r) => !flags.has(r.id));
    // Listings that may be a different item don't count as "cheapest" (or in hints) until resolved.
    const priced = items.filter((i) => i.priceCents !== null && !flags.has(i.id));
    const pool = priced.filter((i) => i.stock !== 'out_of_stock');
    const cheapest = (pool.length ? pool : priced).sort((a, b) => a.priceCents! - b.priceCents!)[0];
    const lastFind = getFinder?.().lastFor(g.id) ?? null;
    return {
      id: g.id, name: g.name, gtin: g.gtin, mpn: g.mpn, items, cheapestItemId: cheapest?.id ?? null, priceMatch: hintsFor(counted), lastFind,
      /** Listings that may be a different item (wrong-product warnings). */
      flagged: flags.size,
      /** Searched again automatically (FIND_EVERY_DAYS); autoFindAt: from when it's due (a night after that), null when off. */
      autoFind: !!g.auto_find,
      autoFindAt: g.auto_find ? dueAt(lastFind?.createdAt ?? g.created_at, cfg.FIND_EVERY_DAYS) : null,
    };
  };
  const mustFinder = () => { const f = getFinder?.(); if (!f) throw new HttpError(503, 'finding at other stores is not available'); return f; };
  const mustFind = (id: number) => { const f = mustFinder().get(id); if (!f) throw new HttpError(404, 'find not found'); return f; };

  // ---- the extension, for the laptop updater (open: it's the public repo's code) ----
  const extFile = (name: string) => { const p = join(cfg.EXTENSION_DIR, name); if (!existsSync(p)) throw new HttpError(404, 'the extension is not built on this server'); return p; };
  app.get('/extension/build.json', { logLevel: 'warn' }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store').type('application/json');
    return readFileSync(extFile('build.json'), 'utf8');
  });
  app.get('/extension/pricewatch-extension.tar.gz', async (_req, reply) => {
    const p = extFile('pricewatch-extension.tar.gz');
    return reply.header('Cache-Control', 'no-store').type('application/gzip').send(createReadStream(p));
  });
  app.get('/extension/pricewatch-extension-update', async (_req, reply) => reply.type('text/plain; charset=utf-8').send(readFileSync(extFile('pricewatch-extension-update'), 'utf8')));
  /** The installer, with this server's address filled in (PUBLIC_URL, else the address it was fetched from). */
  app.get('/extension/install.sh', async (req, reply) => {
    const origin = cfg.PUBLIC_URL?.replace(/\/+$/, '') ?? `${(req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0] ?? req.protocol}://${req.headers.host}`;
    return reply.type('text/plain; charset=utf-8').send(readFileSync(extFile('install.sh'), 'utf8').replaceAll('@PRICEWATCH_URL@', origin));
  });

  /** The week so far (or the last `days`), as the weekly summary alert would say it, and when that's next sent. */
  app.get('/api/summary', async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(31).default(7) }).parse(req.query);
    const s = buildSummary(repo, cfg, { health: () => getWatchdog?.().state() ?? null, backup: () => getBackups?.().status() ?? null }, new Date(), days);
    return { summary: s, schedule: getSummary?.().schedule() ?? null };
  });

  /** The stores' price-match policies behind the hints, with where and when they were read. */
  app.get('/api/price-match', async () => ({
    ...policiesOut(),
    /** After you buy: change-of-mind returns and post-purchase price guarantees, from each store's pages. */
    /** Standard delivery, from each store's delivery page. */
    delivery: { checked: DELIVERY_CHECKED, rules: DELIVERY },
    afterPurchase: { policies: AFTER_POLICIES, noLimitWatchDays: NO_LIMIT_WATCH_DAYS, notFoundWatchDays: NOT_FOUND_WATCH_DAYS },
  }));

  /** Your location: private, for delivery costs and home stores. In the body only, never a URL. */
  app.get('/api/settings/location', async () => ({ location: getLocation(repo.db) }));
  app.put('/api/settings/location', async (req) => {
    const b = z.object({
      postcode: z.string().trim().regex(/^\d{4}$/, 'four digits').refine((p) => stateOf(p) !== null, 'not an Australian postcode'),
      suburb: z.string().trim().min(2).max(40).regex(/^[A-Za-z][A-Za-z .'-]*$/, 'letters, spaces, hyphens and apostrophes only'),
    }).nullable().parse(req.body ?? null);
    const loc = b && { postcode: b.postcode, suburb: b.suburb.replace(/\s+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), state: stateOf(b.postcode)! };
    setLocation(repo.db, loc);
    return { location: loc };
  });

  /**
   * Home stores: each chain's stores (in your saved location's state, else all,
   * by state) and the one you chose. Store lists are public directory data.
   */
  /**
   * Sale-week checking: the sales on now at your listings' stores (with each
   * store's last day), the next one, and the setting.
   */
  app.get('/api/sales', async () => {
    const rows = repo.db.prepare('SELECT domain, store FROM items WHERE paused = 0 AND browse_only = 0').all() as { domain: string; store: string }[];
    const storeOf = new Map(rows.map((r) => [r.domain, r.store]));
    const now = new Date();
    const on = salesNow(rows.map((r) => r.domain), now, cfg).map((s) => ({
      id: s.id, name: s.name, start: s.start, end: s.end,
      stores: s.domains.map((d) => ({ store: storeOf.get(d) ?? d, end: salesOn(d, now, cfg).find((w) => w.id === s.id)?.end ?? s.end })),
      listings: rows.filter((r) => s.domains.includes(r.domain)).length,
    }));
    const next = nextSale(now, cfg.TIMEZONE);
    return { calendar: cfg.SALES === 'on', checking: getSaleChecking(repo.db), usualHours: cfg.CHECK_INTERVAL_HOURS, on, next: { id: next.id, name: next.name, start: next.start, end: next.end } };
  });
  /** After-sale reports: the list (newest first, without lines), and one in full. */
  app.get('/api/sale-reports', async () => ({
    reports: savedReports(repo).map(({ lines: _lines, ...r }) => r),
    next: nextSale(new Date(), cfg.TIMEZONE),
  }));
  app.get<{ Params: { key: string } }>('/api/sale-reports/:key', async (req, reply) => {
    const r = savedReport(repo, req.params.key);
    return r ? { report: r } : reply.code(404).send({ error: 'not_found', message: 'No such report.' });
  });
  app.put('/api/settings/sale-checking', async (req) => {
    const b = z.object({ enabled: z.boolean(), hours: z.number().min(0.5).max(cfg.CHECK_INTERVAL_HOURS) }).parse(req.body);
    const v = setSaleChecking(repo.db, b);
    // Faster now: bring checks forward; slower or off: each listing's next check after this one uses the new rate.
    getScheduler().pullIn();
    return v;
  });

  /** Member programs: which you're in (private, on this server). */
  app.get('/api/settings/memberships', async () => {
    const mine = getMemberships(repo.db);
    return { programs: PROGRAMS.map((p) => ({ id: p.id, name: p.name, memberPrices: p.memberPrices, note: p.note ?? null, member: mine.has(p.id) })) };
  });
  app.put('/api/settings/memberships', async (req) => {
    const { programs } = z.object({ programs: z.array(z.string().max(30)).max(50) }).parse(req.body);
    return { programs: [...setMemberships(repo.db, programs)] };
  });

  app.get('/api/home-stores', async () => {
    const choices = getChoices(repo.db);
    const state = getLocation(repo.db)?.state ?? null;
    return {
      state, checked: STORES_CHECKED,
      chains: CHAINS.map((c) => ({
        id: c.id, name: c.name, choice: choices[c.id] ?? null,
        stores: STORES[c.id].filter((s) => !state || s.state === state || s.id === choices[c.id]).map((s) => ({ id: s.id, name: s.name, state: s.state })),
      })),
    };
  });
  app.put('/api/home-stores/:chain', async (req) => {
    const { chain } = z.object({ chain: z.enum(CHAINS.map((c) => c.id) as [Chain, ...Chain[]]) }).parse(req.params);
    const { storeId } = z.object({ storeId: z.string().max(20).nullable() }).parse(req.body);
    if (storeId !== null && !STORES[chain].some((s) => s.id === storeId)) throw new HttpError(400, 'Not one of that chain’s stores');
    const choices = setChoice(repo.db, chain, storeId);
    // Its listings get checked soon with the new store.
    repo.db.prepare('UPDATE items SET next_check_at = ? WHERE paused = 0 AND browse_only = 0 AND (domain = ? OR domain LIKE ?)')
      .run(new Date().toISOString(), CHAINS.find((c) => c.id === chain)!.domain, `%.${CHAINS.find((c) => c.id === chain)!.domain}`);
    return { choice: choices[chain] ?? null };
  });

  app.get('/api/health', { logLevel: 'warn' }, async () => ({ ok: true, version: VERSION }));

  app.get('/api/status', async () => ({
    ok: true, version: VERSION, items: repo.items().length, scheduler: getScheduler().stats,
    config: { checkIntervalHours: cfg.CHECK_INTERVAL_HOURS, defaultDropThreshold: cfg.DEFAULT_DROP_THRESHOLD, findEveryDays: cfg.FIND_EVERY_DAYS },
    /** The watchdog's view: is pricewatch itself working? */
    health: getWatchdog?.().state() ?? null,
    backup: getBackups?.().status() ?? null,
  }));

  /** Back up the database now (the same copy as the nightly one). */
  app.post('/api/backups', async () => {
    const b = getBackups?.();
    if (!b) throw new HttpError(503, 'backups are not available');
    try { return { backup: await b.runNow(), status: b.status() }; } catch (e) { throw new HttpError(500, (e as Error).message); }
  });

  // ---- items ----
  /** `?spark=60` adds a compact price series per item (null = out of stock) for popup sparklines. */
  app.get('/api/items', async (req) => {
    const { spark, stats } = z.object({ spark: z.coerce.number().int().min(1).max(365).optional(), stats: z.stringbool().optional() }).parse(req.query);
    const from = spark ? rangeFrom(spark) : undefined;
    const flags = flagsByGroup();
    return {
      items: repo.items().map((r) => ({
        ...withFlag(r, flags),
        ...(spark && { spark: repo.history(r.id, from).filter((h) => h.source !== 'extension').map((h) => [h.observed_at, h.stock === 'out_of_stock' ? null : h.price_cents]) }),
        ...(stats && { stats: statsOut(r) }),
      })),
    };
  });

  app.post('/api/items', async (req, reply) => {
    const b = newItem.parse(req.body);
    const url = normaliseUrl(b.url);
    const dup = repo.itemByUrl(url);
    if (dup) return reply.code(409).send({ error: 'exists', message: 'Already tracking this page', item: pub(dup) });
    if (b.groupId) mustGroup(b.groupId);
    const u = new URL(url);
    const row = repo.createItem({
      url, title: b.title, store: browseOnlyStore(u.hostname)?.store ?? (b.store || storeNameFor(u)), domain: u.hostname.replace(/^www\./, ''),
      imageUrl: b.imageUrl, currency: b.currency?.toUpperCase(), gtin: b.gtin, mpn: b.mpn, sku: b.sku, brand: b.brand,
      groupId: b.groupId, alertAnyDrop: b.settings?.alertAnyDrop, dropThresholdPct: b.settings?.dropThresholdPct,
      alertBackInStock: b.settings?.alertBackInStock, targetPriceCents: b.settings?.targetPriceCents,
      browseOnly: b.browseOnly ?? !!browseOnlyStore(u.hostname),
      titleFromPage: b.readTitle !== undefined && b.readTitle.trim() === b.title,
      seen: (() => {
        const member = !!memberProgramFor(getMemberships(repo.db), u.hostname) && b.priceCents != null && b.memberPriceCents != null;
        return { priceCents: effectivePrice(b.priceCents ?? null, b.memberPriceCents ?? null, member), wasPriceCents: b.wasPriceCents, stock: b.stock,
          publicCents: b.priceCents ?? null, memberCents: b.priceCents != null ? b.memberPriceCents ?? null : null, memberApplied: member };
      })(),
    });
    return reply.code(201).send({ item: pub(row) });
  });

  // Read a page on the server, for adding an item without the extension. One at
  // a time: each is a real browser load.
  let extracting: Promise<unknown> = Promise.resolve();
  app.post('/api/extract', async (req) => {
    const { url: raw } = z.object({ url: z.string().trim().url().max(2000).refine((u) => /^https?:/i.test(u), 'http(s) URL only') }).parse(req.body);
    const url = normaliseUrl(raw);
    const existing = repo.itemByUrl(url);
    if (existing) return { url, status: 'ok', httpStatus: null, error: null, existing: pub(existing), store: existing.store, product: null };
    // Known to block the server: don't spend a browser load finding that out again.
    const blocked = browseOnlyStore(new URL(url).hostname);
    if (blocked) return { url, status: 'blocked', httpStatus: null, error: null, browseOnly: true, existing: null, store: blocked.store, product: null };
    const run = extracting.then(() => getScheduler().extract(url));
    extracting = run.catch(() => {});
    const o = await run;
    const r = o.result;
    // The page's canonical URL may already be tracked (e.g. a link with extra path or parameters).
    const canonical = r?.product.canonicalUrl ? (() => { try { return normaliseUrl(r.product.canonicalUrl!); } catch { return null; } })() : null;
    const dup = canonical ? repo.itemByUrl(canonical) : undefined;
    return {
      url, status: o.status, httpStatus: o.httpStatus ?? null, error: o.error ?? null,
      existing: dup ? pub(dup) : null, store: r?.store ?? null, product: r ? r.product : null,
    };
  });

  app.get('/api/items/:id', async (req) => ({ item: pub(mustItem(idParam.parse(req.params).id)) }));

  app.patch('/api/items/:id', async (req) => {
    const { id } = idParam.parse(req.params);
    const before = mustItem(id);
    const b = itemPatch.parse(req.body);
    if (b.groupId) mustGroup(b.groupId);
    // Only a different target re-arms (and maybe alerts); re-saving the same value is a no-op.
    const newTarget = b.settings?.targetPriceCents !== undefined && b.settings.targetPriceCents !== before.target_price_cents;
    repo.updateItem(id, {
      ...(b.title !== undefined && b.title !== before.title && { title: b.title, title_edited: 1 }),
      ...(b.groupId !== undefined && { group_id: b.groupId }),
      ...(b.paused !== undefined && { paused: b.paused ? 1 : 0 }),
      ...(b.identityOk !== undefined && { identity_ok: b.identityOk ? identitySig(before) : null }),
      // Browse-only: the failure state goes (no checks to fail). Back to server
      // checks: the first one right away.
      ...(b.browseOnly === true && !before.browse_only && { browse_only: 1, retry_attempt: 0, fail_streak: 0, broken_alerted: 0, last_status: null, last_error: null }),
      ...(b.browseOnly === false && before.browse_only && { browse_only: 0, next_check_at: new Date().toISOString() }),
      ...(b.settings?.alertAnyDrop !== undefined && { alert_any_drop: b.settings.alertAnyDrop ? 1 : 0 }),
      ...(b.settings?.dropThresholdPct !== undefined && { drop_threshold_pct: b.settings.dropThresholdPct }),
      ...(b.settings?.alertBackInStock !== undefined && { alert_back_in_stock: b.settings.alertBackInStock ? 1 : 0 }),
      // A new target starts unalerted, and is checked against the current price below.
      ...(newTarget && { target_price_cents: b.settings!.targetPriceCents, target_alerted: 0 }),
    });
    if (newTarget && b.settings!.targetPriceCents !== null) await getAlerter().onTargetSet(id);
    if (b.groupId && b.groupId !== before.group_id) {
      repo.db.prepare('UPDATE groups SET gtin = COALESCE(gtin, ?), mpn = COALESCE(mpn, ?) WHERE id = ?').run(before.gtin, before.mpn, b.groupId);
      repo.deleteGroupIfEmpty(before.group_id);
    }
    return { item: pub(repo.item(id)!) };
  });

  // ---- "I bought this" ----
  /** Record a purchase: the price paid (default: the current price) and the day (default: today, in TIMEZONE). */
  app.post('/api/items/:id/purchases', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const item = mustItem(id);
    const b = z.object({ priceCents: cents.positive().optional(), boughtOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.body ?? {});
    const price = b.priceCents ?? item.price_cents;
    if (price === null || price === undefined) throw new HttpError(400, 'no current price: say what you paid');
    const t = today();
    const on = b.boughtOn ?? t;
    if (Number.isNaN(Date.parse(`${on}T00:00:00Z`)) || on > t) throw new HttpError(400, 'the day you bought it can’t be in the future');
    if (on < new Date(Date.parse(`${t}T00:00:00Z`) - 366 * 86_400_000).toISOString().slice(0, 10)) throw new HttpError(400, 'that’s more than a year ago');
    repo.addPurchase(id, price, on, JSON.stringify(windowFor(item, on)));
    return reply.code(201).send({ item: pub(repo.item(id)!) });
  });
  app.delete('/api/purchases/:id', async (req) => {
    const { id } = idParam.parse(req.params);
    const p = repo.purchase(id);
    if (!p) throw new HttpError(404, 'purchase not found');
    repo.deletePurchase(id);
    return { item: pub(repo.item(p.item_id)!) };
  });

  app.delete('/api/items/:id', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    mustItem(id);
    repo.deleteItem(id);
    return reply.code(204).send();
  });

  app.get('/api/items/:id/stats', async (req) => ({ stats: statsOut(mustItem(idParam.parse(req.params).id)) }));

  app.get('/api/items/:id/history', async (req) => {
    const { id } = idParam.parse(req.params);
    const item = mustItem(id);
    const { days } = rangeQuery.parse(req.query);
    return { itemId: id, store: item.store, days, points: historyOut(id, rangeFrom(days)) };
  });

  app.get('/api/items/:id/checks', async (req) => {
    const { id } = idParam.parse(req.params);
    mustItem(id);
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(500).default(50) }).parse(req.query);
    return { checks: repo.checks(id, limit) };
  });

  app.post('/api/items/:id/check', async (req) => {
    const { id } = idParam.parse(req.params);
    if (mustItem(id).browse_only) throw new HttpError(409, 'This listing is browse-only: it updates when you visit its page. Turn browse-only off to have the server check it.');
    const ev = await getScheduler().checkNow(id);
    const item = repo.item(id);
    if (!item) throw new HttpError(404, 'item was deleted during the check');
    return {
      item: pub(item),
      check: ev ? { status: ev.outcome.status, httpStatus: ev.outcome.httpStatus ?? null, durationMs: ev.outcome.durationMs, error: ev.outcome.error ?? ev.outcome.result?.error ?? null } : null,
    };
  });

  /**
   * A reading from the extension while you were on a tracked page. At most one
   * per listing per 10 minutes; alerts like a server check (a drop is alerted
   * once, whoever saw it first).
   */
  app.post('/api/items/:id/observe', async (req) => {
    const { id } = idParam.parse(req.params);
    const item = mustItem(id);
    const b = observation.parse(req.body);
    const host = (u: string) => new URL(u).hostname.replace(/^www\./, '');
    if (host(b.url) !== host(item.url)) throw new HttpError(400, `that page isn't on ${item.domain}`);
    if (b.currency && b.currency.toUpperCase() !== item.currency) throw new HttpError(400, `prices are in ${item.currency}, not ${b.currency}`);
    // A different barcode or model number is a different product (a page that
    // changed under the extension): never a reading of this listing.
    const differs = (x: string | null | undefined, y: string | null, n: (v: string) => string) => !!x && !!y && n(x) !== n(y);
    if (differs(b.gtin, item.gtin, (v) => v.replace(/\D/g, '').replace(/^0+/, '')) || differs(b.mpn, item.mpn, (v) => v.toLowerCase().replace(/[^a-z0-9]/g, ''))) {
      return { recorded: false, skipped: 'different_product', item: pub(item) };
    }
    const r = recordObservation(repo, id, { ...b, wasPriceCents: b.wasPriceCents ?? null });
    if ('skipped' in r) return { recorded: false, skipped: r.skipped, item: pub(repo.item(id) ?? item) };
    const alerts = await getAlerter().onCheck(r);
    return { recorded: true, changed: r.historyId !== undefined, alerts: alerts.map((a) => a.kind), item: pub(repo.item(id)!) };
  });

  /** What the extension needs to recognise tracked pages as you browse. */
  app.get('/api/items/watch', async () => ({
    items: repo.items().filter((r) => !r.paused).map((r) => ({ id: r.id, url: r.url, domain: r.domain, store: r.store, browseOnly: !!r.browse_only, lastSeenAt: r.last_seen_at })),
  }));

  app.post('/api/items/:id/split', async (req) => {
    const { id } = idParam.parse(req.params);
    const item = mustItem(id);
    const groupId = repo.createGroup(item.title, item.gtin, item.mpn);
    repo.updateItem(id, { group_id: groupId });
    repo.deleteGroupIfEmpty(item.group_id);
    return { group: groupOut(repo.group(groupId)!) };
  });

  // ---- groups ----
  app.get('/api/groups', async () => ({ groups: repo.groups().map(groupOut) }));

  /** Which existing products might this listing be? GTIN, then model number, then similar title. */
  app.post('/api/groups/suggest', async (req) => {
    const b = z.object({
      title: z.string().trim().min(1).max(500), gtin: z.string().max(20).nullable().optional(),
      mpn: z.string().max(100).nullable().optional(), url: z.string().max(2000).nullable().optional(),
    }).parse(req.body);
    const groups = repo.groups();
    const byGroup = new Map<number, ItemRow[]>();
    for (const i of repo.items()) byGroup.set(i.group_id, [...(byGroup.get(i.group_id) ?? []), i]);
    const url = b.url ? (() => { try { return normaliseUrl(b.url!); } catch { return b.url; } })() : null;
    return {
      suggestions: suggestGroups({ ...b, url }, groups, byGroup).map((s) => ({
        ...s, group: groupOut(groups.find((g) => g.id === s.groupId)!),
        /** Adding it there would flag it: its barcode or model number disagrees. */
        conflict: wouldConflict({ title: b.title, gtin: b.gtin ?? null, mpn: b.mpn ?? null, url }, byGroup.get(s.groupId) ?? []),
      })),
    };
  });

  app.get('/api/groups/:id', async (req) => ({ group: groupOut(mustGroup(idParam.parse(req.params).id)) }));

  app.patch('/api/groups/:id', async (req) => {
    const { id } = idParam.parse(req.params);
    mustGroup(id);
    const b = z.object({ name: z.string().trim().min(1).max(500).optional(), autoFind: z.boolean().optional() }).parse(req.body);
    if (b.name !== undefined) repo.db.prepare('UPDATE groups SET name = ? WHERE id = ?').run(b.name, id);
    if (b.autoFind !== undefined) repo.db.prepare('UPDATE groups SET auto_find = ? WHERE id = ?').run(b.autoFind ? 1 : 0, id);
    return { group: groupOut(repo.group(id)!) };
  });

  /** Move every item of `fromGroupId` into this group, then delete the empty group. */
  app.post('/api/groups/:id/merge', async (req) => {
    const { id } = idParam.parse(req.params);
    const target = mustGroup(id);
    const { fromGroupId } = z.object({ fromGroupId: z.number().int().positive() }).parse(req.body);
    if (fromGroupId === id) throw new HttpError(400, 'cannot merge a group into itself');
    const from = mustGroup(fromGroupId);
    repo.db.prepare('UPDATE items SET group_id = ? WHERE group_id = ?').run(id, fromGroupId);
    repo.db.prepare('UPDATE groups SET gtin = COALESCE(gtin, ?), mpn = COALESCE(mpn, ?) WHERE id = ?').run(from.gtin, from.mpn, target.id);
    repo.deleteGroupIfEmpty(fromGroupId);
    return { group: groupOut(repo.group(id)!) };
  });

  app.get('/api/groups/:id/history', async (req) => {
    const { id } = idParam.parse(req.params);
    const g = mustGroup(id);
    const { days } = rangeQuery.parse(req.query);
    const from = rangeFrom(days);
    return {
      groupId: id, name: g.name, days,
      series: (() => {
        const rows = repo.itemsInGroup(id);
        const flags = productConflicts(rows);
        // flagged: may be a different item (Compare leaves it out until it's resolved).
        return rows.map((i) => ({ itemId: i.id, store: i.store, title: i.title, url: i.url, points: historyOut(i.id, from), stats: statsOut(i), flagged: flags.has(i.id) }));
      })(),
    };
  });

  // ---- find at other stores ----
  /** Stores that can be searched for this product (sections, default ticks), and its latest find. */
  app.get('/api/groups/:id/find', async (req) => {
    const { id } = idParam.parse(req.params);
    mustGroup(id);
    const f = mustFinder();
    return { sections: f.storeChoices(id), last: f.lastFor(id), timing: f.timing };
  });

  /** Start a find (a background job of a few minutes). A find already going for it is returned instead. */
  app.post('/api/groups/:id/find', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    mustGroup(id);
    const { stores } = z.object({ stores: z.array(z.string().max(40)).min(1).max(50) }).parse(req.body);
    let runId: number;
    try { runId = mustFinder().start(id, stores); } catch (e) { throw new HttpError(400, (e as Error).message); }
    return reply.code(202).send({ find: mustFind(runId) });
  });

  app.get('/api/finds/:id', async (req) => ({ find: mustFind(idParam.parse(req.params).id) }));

  app.post('/api/finds/:id/cancel', async (req) => {
    const { id } = idParam.parse(req.params);
    mustFind(id);
    mustFinder().cancel(id);
    return { find: mustFind(id) };
  });

  /** Track the ticked results, as listings of the find's product. */
  app.post('/api/finds/:id/track', async (req) => {
    const { id } = idParam.parse(req.params);
    const { resultIds } = z.object({ resultIds: z.array(z.number().int().positive()).min(1).max(100) }).parse(req.body);
    const r = mustFinder().track(id, resultIds);
    if (!r) throw new HttpError(404, 'find not found');
    const f = mustFind(id);
    return { added: r.added.map(pub), skipped: r.skipped, find: f, group: groupOut(mustGroup(f.groupId)) };
  });

  // ---- alerts ----
  app.get('/api/alerts', async (req) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(500).default(50) }).parse(req.query);
    const rows = repo.db.prepare('SELECT * FROM alert_log ORDER BY id DESC LIMIT ?').all(limit) as any[];
    return { alerts: rows.map((r) => ({ id: r.id, itemId: r.item_id, kind: r.kind, priority: r.priority, title: r.title, message: r.message, url: r.url, sentAt: r.sent_at, delivered: !!r.delivered, error: r.error })) };
  });

  /** Send a test notification to the ntfy topic. */
  app.post('/api/alerts/test', async (_req, reply) => {
    const delivered = await getAlerter().sendNow(testAlert());
    const row = repo.db.prepare('SELECT error FROM alert_log ORDER BY id DESC LIMIT 1').get() as { error: string | null };
    return delivered ? { ok: true, topic: cfg.NTFY_TOPIC } : reply.code(502).send({ error: 'ntfy_failed', message: row.error ?? 'ntfy did not accept the message' });
  });

  /**
   * DEBUG=1 only: pretend a check saw this price/stock, then run the alert rules.
   * Lets you fire each kind of alert on demand to test the phone setup.
   */
  if (cfg.DEBUG === '1') {
    app.post('/api/debug/simulate', async (req) => {
      const b = z.object({ itemId: z.number().int().positive(), priceCents: cents.nullable().optional(), stock: stock.optional(), fail: z.enum(['price_not_found', 'blocked', 'timeout', 'nav_error']).optional() }).parse(req.body);
      const item = mustItem(b.itemId);
      const outcome: CheckOutcome = b.fail ? { status: b.fail, durationMs: 0, error: `simulated ${b.fail}` } : {
        status: 'ok', httpStatus: 200, durationMs: 0,
        result: { ok: true, extractor: 'simulate', store: item.store, version: 'debug', sources: {}, product: { priceCents: b.priceCents === null ? undefined : b.priceCents ?? item.price_cents ?? undefined, stock: b.stock ?? item.stock } },
      };
      const ev = recordCheck(repo, { ...cfg, RETRY_DELAYS_SECONDS: [] }, item.id, outcome, 'schedule', new Date());
      const alerts = ev ? await getAlerter().onCheck(ev) : [];
      return { item: pub(repo.item(item.id)!), baseline: ev?.baseline ?? false, alerts: alerts.map((a) => ({ kind: a.kind, priority: a.priority, title: a.title, message: a.message })) };
    });
  }

  return app;
}
