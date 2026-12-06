// Small display pieces shared by the extension popup and the web dashboard.
import { h } from './dom.ts';
import { ago, money, STATUS_LABEL, STOCK_LABEL } from './format.ts';
import { unitBase, unitCents } from '../../../shared/src/units.ts';
import type { SalesInfo, Size } from './types.ts';
import type { Group, Item, PolicyKind } from './types.ts';

/** Product image, or a plain placeholder if there's none or it fails to load. */
export const productImg = (src: string | null | undefined) => {
  if (!src) return h('div.noimg', { 'aria-hidden': 'true' });
  const img = h('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => img.replaceWith(h('div.noimg', { 'aria-hidden': 'true' })), { once: true });
  return img;
};

/** In stock / Out of stock, in the page's own words where it has them ("Only 3 left in stock", "Currently unavailable"). */
export const stockBadge = (it: Item) => {
  const own = it.availability?.startsWith('No featured offer') ? 'No featured offer' : it.availability;
  return h('span', { class: `badge ${it.stock}`, title: it.availability ?? '' }, own && own.length <= 40 ? own : STOCK_LABEL[it.stock]);
};

/** "Sold by Prismtek · ships from Amazon", where the page says (Amazon's buy box). */
export const sellerLine = (it: Item) => (it.seller
  ? h('span.seller', { title: it.marketplace ? 'A marketplace seller: store price-match policies often leave these out' : '' }, `Sold by ${it.seller}${it.shipsFrom ? ` · ships from ${it.shipsFrom}` : ''}`)
  : it.availability?.startsWith('No featured offer') ? h('span.seller', null, 'No featured offer: only other sellers’ offers (see all buying options)') : null);

/** "Member price · $199.98 regular": the price shown is your member price (not a sale: no strike-through). */
export const memberLine = (it: Item) => (it.member
  ? h('span.member', { title: it.member.program ? `Your ${it.member.program} price (Settings → Member programs)` : '' },
    'Member price', it.member.publicPriceCents !== null ? ` · ${money(it.member.publicPriceCents, it.currency)} regular` : '')
  : null);

const dayText = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-AU', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const hoursText = (h: number) => (h === 1 ? 'hour' : `${Number.isInteger(h) ? h : h.toFixed(1)} h`);

/**
 * "Boxing Day sales: checking every 2 h until 4 Jan (Myer until 10 Jan)", or,
 * within 3 weeks of the next one, when it starts. Null otherwise.
 */
export function saleBanner(s: SalesInfo | null, today = new Date().toISOString().slice(0, 10)) {
  if (!s?.calendar) return null;
  if (s.on.length) {
    return h('div.sale-banner', null, ...s.on.map((x) => {
      // Most stores end together; the ones that run longer are named.
      const until = x.stores.reduce((m, o) => (o.end < m ? o.end : m), x.end);
      const later = [...new Map(x.stores.filter((st) => st.end > until).map((st) => [st.store, st])).values()];
      const extra = later.length ? ` (${later.map((st) => `${st.store} until ${dayText(st.end)}`).join(', ')})` : '';
      return h('p', null, h('strong', null, x.name), s.checking.enabled
        ? `: checking every ${hoursText(s.checking.hours)} until ${dayText(until)}${extra}.`
        : ': on now. Sale-week checking is off (Settings).');
    }));
  }
  const days = Math.round((Date.parse(s.next.start) - Date.parse(today)) / 86_400_000);
  if (days > 21 || !s.checking.enabled) return null;
  return h('div.sale-banner.soon', null, h('p', null, h('strong', null, s.next.name), `: checking every ${hoursText(s.checking.hours)} from ${dayText(s.next.start)} to ${dayText(s.next.end)}.`));
}

/** Things with a price and a pack size: listings and find results. */
interface Sized { priceCents: number | null; currency: string; size?: Size | null; member?: unknown }

/**
 * The base for comparing these by unit: one per product card or find, so
 * "$1.20/100 g" never sits beside "$11/kg". The kind most of them share.
 */
export function unitBaseFor(rows: Sized[]) {
  const sized = rows.filter((r) => r.size && r.priceCents !== null);
  if (!sized.length) return null;
  const kinds = new Map<string, number>();
  for (const r of sized) kinds.set(r.size!.kind, (kinds.get(r.size!.kind) ?? 0) + 1);
  const kind = [...kinds].sort((a, b) => b[1] - a[1])[0]![0] as Size['kind'];
  return { kind, ...unitBase(kind, sized.filter((r) => r.size!.kind === kind).map((r) => r.size!.amount)) };
}

/** "13 kg · $2.73/kg" (your price; "member" when it's a member price). */
export function unitLine(r: Sized, base = unitBaseFor([r])) {
  if (!r.size || r.priceCents === null) return null;
  if (!base || base.kind !== r.size.kind) return h('span.unit', null, r.size.text);
  return h('span.unit', null, `${r.size.text} · ${money(unitCents(r.priceCents, r.size, base), r.currency)}/${base.per}${r.member ? ' member' : ''}`);
}

/**
 * "Cheapest per kg: $2.73 at Petbarn (13 kg)", when two or more listings of a
 * product come in different sizes (a bigger bag is often cheaper by the kg).
 */
export function bestPerUnit(rows: (Sized & { store: string; stock?: string })[]) {
  const base = unitBaseFor(rows);
  if (!base) return null;
  const same = rows.filter((r) => r.size?.kind === base.kind && r.priceCents !== null && r.stock !== 'out_of_stock');
  if (new Set(same.map((r) => r.size!.amount)).size < 2) return null;
  const per = (r: Sized) => unitCents(r.priceCents!, r.size!, base);
  const best = same.reduce((a, b) => (per(b) < per(a) ? b : a));
  return h('div.best-unit', null, `Cheapest per ${base.per}: `, h('strong', null, money(per(best), best.currency)), ` at ${best.store} (${best.size!.text}${best.member ? ', member price' : ''})`);
}

/** Standard delivery for this item alone: "+$9.95 delivery (free on orders over $99) · free click & collect". */
export const deliveryLine = (it: Item) => {
  const d = it.delivery;
  if (!d || it.browseOnly && it.priceCents === null) return null;
  return h(`span.delivery${d.feeCents === null ? '.unknown' : ''}`, { title: 'Standard delivery for this item on its own, from the store’s delivery page (Price-match & returns policies).' },
    [d.text, d.freeCollect ? 'free click & collect' : null].filter(Boolean).join(' · '));
};

/**
 * The cheapest delivered price among a product's listings, when delivery changes
 * the answer: another store, or a higher total than the cheapest price.
 */
export function withDeliverySummary(its: Item[], cheapestId: number | null | undefined): HTMLElement | null {
  const priced = its.filter((i) => i.priceCents !== null && i.stock !== 'out_of_stock' && !i.identity?.flagged);
  const known = priced.filter((i) => i.delivery?.totalCents != null);
  if (!known.length || priced.length < 2) return null;
  const best = known.reduce((a, b) => (b.delivery!.totalCents! < a.delivery!.totalCents! ? b : a));
  const cheapest = its.find((i) => i.id === cheapestId);
  if (best.id === cheapest?.id && best.delivery!.feeCents === 0) return null;
  const unknown = priced.length - known.length;
  return h('div.with-delivery', null, 'With delivery: ', h('strong', null, money(best.delivery!.totalCents!, best.currency)), ` at ${best.store}`,
    unknown ? h('span.muted', null, ` · not known at ${unknown} other store${unknown === 1 ? '' : 's'}`) : null);
}

/** Stock at your home store: "At Sydney City: in stock · Low stock". */
export const homeStoreLine = (it: Item) => {
  const hs = it.homeStore;
  if (!hs) return null;
  const state = hs.stock === 'in_stock' ? 'in stock' : hs.stock === 'out_of_stock' ? 'not in stock' : hs.stock === null && !hs.note ? 'not checked yet' : null;
  return h(`span.home-store${hs.stock ? `.${hs.stock}` : ''}`, { title: 'Your home store for this chain (Settings)' },
    `At ${hs.name}: ${[state, hs.note].filter(Boolean).join(' · ')}`);
};

/** "Updates on visits": a browse-only listing (no server checks). */
export const browseBadge = (it: Item) => (it.browseOnly
  ? h('span.badge.browse', { title: `The server doesn’t check this listing: its price updates when you open the page in Brave${it.lastSeenAt ? ` (last seen ${ago(it.lastSeenAt)})` : ''}.` }, 'Updates on visits')
  : null);

/** When it was last read: "Updated when you visit · last seen 3 days ago", or the server's schedule. */
export function whenText(it: Item): string {
  if (it.browseOnly) return `Updated when you visit · last seen ${it.lastSeenAt ? ago(it.lastSeenAt) : 'when you added it'}`;
  const next = it.paused ? 'paused' : `next check ${new Date(it.nextCheckAt).toLocaleString('en-AU', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
  return `Checked ${ago(it.lastCheckedAt)}${it.lastError ? ` (${it.lastError})` : ''} · ${next}${it.lastSeenAt ? ` · seen while browsing ${ago(it.lastSeenAt)}` : ''}`;
}

/** "⚠ Blocked by the site (3 checks in a row)" when the last check failed. */
export function problemLine(it: Item) {
  const failing = !it.browseOnly && it.lastStatus && it.lastStatus !== 'ok';
  return failing ? h('div.problem', null, `⚠ ${STATUS_LABEL[it.lastStatus!] ?? it.lastStatus}${it.failStreak > 1 ? ` (${it.failStreak} checks in a row)` : ''}`) : null;
}

/** "Target $150", or a green "At target $150" when it's at or under it and buyable. */
export function targetBadge(it: Item) {
  const t = it.settings.targetPriceCents;
  if (t === null) return null;
  const hit = it.priceCents !== null && it.priceCents <= t && it.stock !== 'out_of_stock';
  return h(`span.badge.target${hit ? '.hit' : ''}`, { title: hit ? 'At or under your target price' : 'Your target price' }, `${hit ? 'At target' : 'Target'} ${money(t)}`);
}

/** Role/keyboard attributes for a clickable row that expands. */
export const clickable = (expanded: boolean, onToggle: () => void) => ({
  role: 'button', tabindex: '0', 'aria-expanded': String(expanded), onclick: onToggle,
  onkeydown: (e: KeyboardEvent) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onToggle(); } },
});

/**
 * Target price field, in dollars. Empty = no target. Calls back with cents (or
 * null); an invalid entry is put back to `cents`.
 */
export function targetInput(cents: number | null, onChange?: (c: number | null) => void) {
  const el = h('input', { type: 'number', min: '0.01', step: '0.01', placeholder: 'none', value: cents === null ? '' : (cents / 100).toFixed(cents % 100 ? 2 : 0), 'aria-label': 'Target price ($)' });
  const read = (): number | null | undefined => {
    if (el.value.trim() === '') return null;
    const v = Math.round(Number(el.value) * 100);
    return Number.isFinite(v) && v >= 1 ? v : undefined;
  };
  el.addEventListener('change', () => {
    const v = read();
    if (v === undefined) { el.value = cents === null ? '' : String(cents / 100); return; }
    cents = v;
    onChange?.(v);
  });
  return { el, value: () => read() ?? null };
}

// ---------- price-match hints ----------

const readDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });

/** The product's best hint, one line for its card: "Officeworks beats JB Hi-Fi by 5%: about $379.05". */
export function hintSummary(g: Group) {
  const best = g.priceMatch?.[0];
  if (!best) return null;
  return h('div.pm-summary', { title: 'A price-match hint, not a promise: open a store to see the conditions' }, best.text);
}

/**
 * Hints for one listing, in its details: as the store that would match, and as
 * the cheaper listing another store would match. With how to claim, the
 * conditions, what to check, and the policy page it came from.
 * `policiesHref`: where the list of all stores' policies is (the dashboard).
 */
export function hintBlock(it: Item, g: Group, policiesHref: string | null) {
  const mine = (g.priceMatch ?? []).filter((x) => x.matcherItemId === it.id || x.competitorItemId === it.id);
  if (!mine.length) return null;
  return h('div.pm', { role: 'note' },
    ...mine.map((x) => h('div.pm-hint', null,
      h('div.pm-text', null, x.matcherItemId === it.id ? x.text : x.competitorText),
      x.policy.claim ? h('div.pm-claim', null, x.policy.claim) : null,
      h('ul.pm-checks', null, ...[...x.caveats, ...x.policy.conditions].map((c) => h('li', null, c))),
      h('div.pm-source', null,
        x.policy.source ? h('a', { href: x.policy.source, target: '_blank', rel: 'noopener noreferrer' }, `${x.policy.store} policy page`) : `${x.policy.store} policy`,
        ` (read ${readDate(x.policy.checked)}). A hint, not a promise: the store decides on the day.`),
    )),
    policiesHref ? h('a.pm-all', { href: policiesHref, target: policiesHref.startsWith('#') ? null : '_blank', rel: 'noopener' }, 'All stores’ price-match policies') : null,
  );
}

export const KIND_LABEL: Record<PolicyKind, string> = {
  beat: 'Beats', beat_unstated: 'Beats (amount not stated)', match: 'Matches', may_match: 'May match', none: 'No policy found', unknown: 'Couldn’t read',
};
export { readDate };

// ---------- automatic re-search ----------

/**
 * "Search other stores again automatically" for a product, with when it's next
 * due. `everyDays` 0 (or unknown): the server has it off, so just say that.
 */
export function autoFindField(g: Group, everyDays: number | undefined, onChange: (on: boolean) => Promise<void>) {
  if (!everyDays) return h('div.auto-find.muted', null, 'Automatic searches of other stores are off on the server (FIND_EVERY_DAYS=0).');
  const box = h('input', { type: 'checkbox', checked: g.autoFind !== false });
  const when = h('span.muted', null, autoFindWhen(g, everyDays));
  box.addEventListener('change', async () => {
    box.disabled = true;
    try { await onChange(box.checked); } finally { box.disabled = false; }
  });
  return h('div.auto-find', null, h('label', null, box, `Search other stores again automatically (every ${everyDays} days, at night)`), when);
}

export function autoFindWhen(g: Group, everyDays: number): string {
  if (g.autoFind === false || !g.autoFindAt) return '';
  const due = new Date(g.autoFindAt);
  return due.getTime() <= Date.now() ? 'Due: tonight, or the next free night.' : `Next: the first night after ${due.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}.`;
}

// ---------- sale seasons ----------

/** "📅 Usually cheaper in late November (Black Friday)… Next: from 23 Nov." Null until the history backs one. */
export function seasonLine(st: Item['stats']) {
  const s = st?.season;
  if (!s) return null;
  const start = new Date(`${s.next.start}T00:00:00Z`).toLocaleDateString('en-AU', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  const on = s.next.start <= new Date().toISOString().slice(0, 10);
  return h('div.season', { title: 'From this listing’s own price history in past years' },
    `${s.text}. ${on ? 'That time is now.' : `Next: from ${start}${s.next.estimated ? ' (estimated dates)' : ''}.`}`);
}

// ---------- wrong-product warnings ----------

/** On the product: "⚠ 1 store may be a different item". */
export function flagSummary(g: Group) {
  const n = g.flagged ?? 0;
  if (!n) return null;
  return h('div.flag-summary', null, `⚠ ${n} ${n === 1 ? 'store' : 'stores'} may be a different item`);
}

/** On the listing row. */
export const flagBadge = (it: Item) => (it.identity?.flagged ? h('span.badge.flag-badge', { title: it.identity.reason ?? '' }, 'Different item?') : null);

/**
 * In the listing's details: why, and what to do. Separate makes it its own
 * product; "It's the same product" keeps it here (asked again if its barcode
 * or model number changes). Not counted for Cheapest, hints or compare until then.
 */
export function flagBlock(it: Item, groupSize: number, act: { separate: () => Promise<void>; same: () => Promise<void> }) {
  if (!it.identity?.flagged) return null;
  const busy = (fn: () => Promise<void>) => async (e: Event) => { const b = e.currentTarget as HTMLButtonElement; b.disabled = true; try { await fn(); } finally { b.disabled = false; } };
  return h('div.idflag', { role: 'note' },
    h('strong', null, 'May be a different item: '), `${it.identity.reason}.`,
    h('div.muted', null, 'Not counted for Cheapest or price-match hints until you choose.'),
    h('div.actions', null,
      groupSize > 1 ? h('button', { onclick: busy(act.separate) }, 'Separate') : null,
      h('button', { onclick: busy(act.same) }, 'It’s the same product')));
}

/** Before adding or tracking a found listing: "⚠ Maybe a different item: …". */
export const conflictLine = (reason: string | null | undefined) => (reason ? h('span.conflict-line', null, `⚠ Maybe a different item: ${reason}`) : null);

// ---------- "I bought this" ----------

const shortDay = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** On the listing: "Bought for $418 on 3 Dec · returns until 2 Jan". */
export const purchaseLine = (it: Item) => (it.purchase
  ? h('span.bought', null, `Bought for ${money(it.purchase.priceCents)} on ${shortDay(it.purchase.boughtOn)} · ${it.purchase.short}`)
  : null);

/**
 * In the listing's details: "I bought this" (price paid and day, defaulting
 * to the current price and today), or the purchase with what the store offers
 * after buying, a link to its page, and once drops are no longer watched,
 * Pause checks in one tap.
 */
export function purchaseBlock(it: Item, act: { buy: (b: { priceCents: number; boughtOn: string }) => Promise<void>; remove: (id: number) => Promise<void>; pause: () => Promise<void> }) {
  const p = it.purchase;
  const busy = (fn: () => Promise<void>) => async (e: Event) => { const b = e.currentTarget as HTMLButtonElement; b.disabled = true; try { await fn(); } finally { b.disabled = false; } };
  if (p) {
    const ended = !p.watching;
    return h('div.purchase', { role: 'group', 'aria-label': 'Your purchase' },
      h('div', null, h('strong', null, `Bought for ${money(p.priceCents)} on ${shortDay(p.boughtOn)}`),
        it.priceCents !== null && it.priceCents < p.priceCents ? h('span.bought-down', null, ` · ${money(p.priceCents - it.priceCents)} cheaper now`) : null),
      h('div', null, `${p.line}.`),
      p.guarantee ? h('div.muted', null, `If you bought ${p.guarantee.requires.replace(/ bought in the same transaction$/, '')} with it: ${p.guarantee.text}, until ${shortDay(p.guarantee.until)}. ${p.guarantee.claim}.`) : null,
      p.note ? h('div.muted', null, p.note) : null,
      h('div.muted', null,
        p.watching ? `You’ll get an alert if it drops below ${money(p.priceCents)} by ${shortDay(p.watchUntil!)}.` : p.kind === 'none' ? 'No purchase alerts here: ordinary drop alerts still come.' : 'Drops below what you paid are no longer alerted.',
        p.source ? h('span', null, ' ', h('a', { href: p.source, target: '_blank', rel: 'noopener noreferrer' }, 'Store’s policy'), p.checked ? ` (read ${shortDay(p.checked)})` : '') : null),
      h('div.actions', null,
        ended && !it.paused ? h('button', { onclick: busy(act.pause) }, 'Pause checks') : null,
        h('button.link', { onclick: busy(() => act.remove(p.id)) }, 'Remove purchase')));
  }
  const price = h('input', { type: 'number', min: '0.01', step: '0.01', required: true, value: it.priceCents !== null ? (it.priceCents / 100).toFixed(it.priceCents % 100 ? 2 : 0) : '', 'aria-label': 'Price paid ($)' });
  const day = h('input', { type: 'date', required: true, value: localToday(), max: localToday(), 'aria-label': 'Day you bought it' });
  const err = h('span.error');
  const form = h('form.buy-form', { hidden: true, onsubmit: async (e: Event) => {
    e.preventDefault();
    const cents = Math.round(Number(price.value) * 100);
    if (!Number.isFinite(cents) || cents < 1) { err.textContent = 'Enter the price you paid.'; return; }
    const b = form.querySelector('button[type=submit]') as HTMLButtonElement; b.disabled = true;
    try { await act.buy({ priceCents: cents, boughtOn: day.value }); } catch (x) { err.textContent = (x as Error).message; b.disabled = false; }
  } },
    h('label', null, 'Paid $', price), h('label', null, 'on ', day),
    h('button.primary', { type: 'submit' }, 'Save'), err);
  const open = h('button', { onclick: () => { form.hidden = false; open.hidden = true; price.focus(); } }, 'I bought this');
  return h('div.purchase.none', null, open, form);
}
