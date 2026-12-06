// pricewatch web dashboard: everything the popup does, from any browser on the
// tailnet or LAN (phone included), plus adding a product by pasting its URL.
import { ApiError, clearKey, getKey, setKey } from './source.ts';
import '../../extension/src/lib/base.css';
import './web.css';
import { api } from '../../extension/src/lib/api.ts';
import { h } from '../../extension/src/lib/dom.ts';
import { ago, money, STATUS_LABEL, STOCK_LABEL } from '../../extension/src/lib/format.ts';
import { sparkline } from '../../extension/src/lib/sparkline.ts';
import { autoFindField, saleBanner, unitLine, unitBaseFor, bestPerUnit, memberLine, deliveryLine, withDeliverySummary, homeStoreLine, purchaseBlock, purchaseLine, sellerLine, conflictLine, flagBadge, flagBlock, flagSummary, seasonLine, browseBadge, clickable, hintBlock, hintSummary, KIND_LABEL, problemLine, productImg, readDate, stockBadge, targetBadge, targetInput, whenText } from '../../extension/src/lib/bits.ts';
import type { SaleReport, SaleReportHead, SaleVerdict, SalesInfo, MemberProgram, DeliveryRule, HomeStores, HomeStoreChain, AfterPolicy, AfterPurchasePolicies, SummaryEntry, BackupStatus, ExtractResponse, Find, ServerStatus, FindResult, FindStore, FindTiming, Group, Item, Policy, Suggestion } from '../../extension/src/lib/types.ts';

const SPARK_DAYS = 60;
const app = document.getElementById('app')!;

let items: Item[] = [];
let groups: Group[] = [];
let openItemId: number | null = null;
let openGroupId: number | null = null;
let filter = '';
let defaultThreshold = 10;
let version = '';
let status: ServerStatus | null = null;
let sales: SalesInfo | null = null;
/** The server's FIND_EVERY_DAYS (0 = automatic searches off). */
const findEveryDays = () => status?.config?.findEveryDays;

const notice = (kind: 'ok' | 'warn' | 'error', ...c: (Node | string)[]) => h('div', { class: `notice ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, ...c);
const errText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));
const historyHref = (groupId: number, itemId?: number) => `/history.html?group=${groupId}${itemId ? `&item=${itemId}` : ''}`;
const route = () => (location.hash.replace(/^#\/?/, '') || 'list').split('?')[0]!;

// ---------- shell ----------

function shell(...content: (Node | null)[]) {
  const tab = (id: string, label: string) => h('a', { href: `#/${id === 'list' ? '' : id}`, 'aria-current': route() === id ? 'page' : null }, label);
  app.replaceChildren(
    h('header.top', null,
      h('a.brand', { href: '#/' }, h('img', { src: '/icon.svg', alt: '', width: 22, height: 22 }), 'pricewatch'),
      h('nav.tabs', { 'aria-label': 'Sections' }, tab('list', `Products${items.length ? ` (${new Set(items.map((i) => i.groupId)).size})` : ''}`), tab('summary', 'Week'), tab('compare', 'Compare'), tab('add', 'Add'), tab('alerts', 'Alerts')),
      h('a.settings-link', { href: '#/settings', 'aria-current': route() === 'settings' ? 'page' : null }, 'Settings'),
      h('button.link.signout', { onclick: () => { clearKey(); void start(); } }, 'Sign out'),
    ),
    ...[healthBanner(), ...content].filter((c): c is Node => c !== null),
    h('footer.foot', null, version ? `pricewatch ${version} · ` : '', h('a', { href: '#/price-match' }, 'Price-match & returns policies'), ' · ', h('a', { href: '#/settings' }, 'Settings')),
  );
}

/** The watchdog says pricewatch itself is in trouble, or the last backup failed. */
function healthBanner() {
  const hl = status?.health;
  const bk = status?.backup;
  if (hl?.unwell) {
    return h('div.banner.unwell', { role: 'alert' },
      h('strong', null, 'pricewatch is unwell'), ` since ${new Date(hl.since!).toLocaleString('en-AU', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`,
      ...hl.details.map((d) => h('div', null, d)),
      h('div.muted', null, 'Alerts about single listings are held until checks work again. You’ll get an alert when they do.'));
  }
  if (bk?.error && route() !== 'alerts') {
    return h('div.banner.warn', { role: 'status' }, h('strong', null, 'The last backup failed. '), h('a', { href: '#/alerts' }, 'Details'));
  }
  return null;
}

// ---------- sign in ----------

function renderLogin(message?: string) {
  const key = h('input', { type: 'password', autocomplete: 'current-password', required: true, 'aria-label': 'API key', placeholder: 'API key' });
  const err = h('div', null, message ? notice('error', message) : null);
  const go = h('button.primary', { type: 'submit' }, 'Sign in');
  app.replaceChildren(h('form.login', { onsubmit: async (e: Event) => {
    e.preventDefault();
    go.disabled = true;
    setKey(key.value.trim());
    try { await api.items(1); await start(); }
    catch (x) { clearKey(); go.disabled = false; err.replaceChildren(notice('error', x instanceof ApiError && x.kind === 'unauthorized' ? 'That key isn’t right.' : errText(x))); }
  } },
    h('h1', null, h('img', { src: '/icon.svg', alt: '', width: 28, height: 28 }), 'pricewatch'),
    h('p.muted', null, 'Enter the API_KEY from the server’s .env. It’s kept in this browser only.'),
    // A hidden username helps password managers file the key under this site.
    h('input', { type: 'text', autocomplete: 'username', value: 'pricewatch', hidden: true, 'aria-hidden': 'true', tabindex: '-1' }),
    key, go, err));
  key.focus();
}

// ---------- product list ----------

async function load() {
  let st: ServerStatus | null;
  [items, groups, st, sales] = await Promise.all([api.items(SPARK_DAYS), api.groups(), api.status().catch(() => status), api.sales().catch(() => sales)]);
  status = st;
}

function renderList() {
  const search = h('input', { type: 'search', placeholder: 'Search products or stores', value: filter, 'aria-label': 'Search products or stores' });
  const list = h('ul.products', { 'aria-label': 'Products' });
  const fill = () => {
    const q = filter.trim().toLowerCase();
    const byGroup = new Map<number, Item[]>();
    for (const it of items) byGroup.set(it.groupId, [...(byGroup.get(it.groupId) ?? []), it]);
    const known = new Set(groups.map((g) => g.id));
    const cards = [
      ...groups.filter((g) => byGroup.has(g.id)).map((g) => ({ g, its: byGroup.get(g.id)! })),
      ...items.filter((i) => !known.has(i.groupId)).map((i) => ({ g: { id: i.groupId, name: i.title, gtin: null, mpn: null, items: [i], cheapestItemId: i.id } as Group, its: [i] })),
    ].filter(({ g, its }) => !q || g.name.toLowerCase().includes(q) || its.some((i) => i.title.toLowerCase().includes(q) || i.store.toLowerCase().includes(q)));
    list.replaceChildren(...(cards.length ? cards.map(({ g, its }) => productCard(g, its))
      : [h('li.empty', null, items.length ? 'Nothing matches.' : h('span', null, 'Nothing tracked yet. ', h('a', { href: '#/add' }, 'Add a product'), ' by pasting its link, or use the browser extension.'))]));
  };
  search.addEventListener('input', () => { filter = search.value; fill(); });
  fill();
  shell(saleBanner(sales), h('div.toolbar', null, search, h('button', { onclick: () => void refresh() }, 'Refresh')), list);
}

async function refresh() {
  try { await load(); renderList(); } catch (e) { handle(e); }
}

function productCard(g: Group, its: Item[]) {
  const sorted = [...its].sort((a, b) => (a.id === g.cheapestItemId ? -1 : b.id === g.cheapestItemId ? 1 : (a.priceCents ?? Infinity) - (b.priceCents ?? Infinity)));
  const cheapest = its.find((i) => i.id === g.cheapestItemId) ?? sorted[0]!;
  const image = its.find((i) => i.imageUrl)?.imageUrl;
  return h('li.product', { dataset: { group: String(g.id) } },
    h('div.product-head', null,
      productImg(image),
      h('div.product-title', null,
        h('h2', null, g.name),
        h('div.meta', null,
          cheapest.priceCents !== null ? h('span', null, its.length > 1 ? 'from ' : '', h('strong.price', null, money(cheapest.priceCents, cheapest.currency)), its.length > 1 ? ` at ${cheapest.store}` : '') : h('span', null, 'Checking…'),
          its.length > 1 ? h('span.muted', null, `· ${its.length} stores`) : null,
          h('button.link.edit-product', { 'aria-expanded': String(openGroupId === g.id), onclick: () => { openGroupId = openGroupId === g.id ? null : g.id; renderList(); } }, openGroupId === g.id ? 'Close' : 'Edit product'),
          findLink(g)),
        flagSummary(g),
        withDeliverySummary(its, g.cheapestItemId),
        bestPerUnit(its),
        hintSummary(g),
      ),
      h('a.spark-link', { href: historyHref(g.id, cheapest.id), title: 'Price history', 'aria-label': `Price history for ${g.name}` }, sparkline(cheapest.spark ?? [], { days: SPARK_DAYS, width: 120, height: 34 })),
    ),
    openGroupId === g.id ? groupPanel(g) : null,
    h('ul.listings', { 'aria-label': `Stores for ${g.name}` }, ...sorted.map((it) => listing(it, g, its.length, its.length > 1 && it.id === g.cheapestItemId, unitBaseFor(its)))),
  );
}

/** "Find at other stores", or how the product's latest find is going. */
function findLink(g: Group) {
  const f = g.lastFind;
  if (f && (f.status === 'queued' || f.status === 'running')) return h('a.find-link.busy', { href: `#/find/${f.id}` }, 'Searching other stores…');
  if (f && f.status === 'done' && f.found) return h('a.find-link.found', { href: `#/find/${f.id}` }, `Found at other stores (${f.found})`);
  return h('a.find-link', { href: `#/find?group=${g.id}` }, 'Find at other stores');
}

function listing(it: Item, g: Group, groupSize: number, isCheapest: boolean, base = unitBaseFor([it])) {
  const open = openItemId === it.id;
  return h('li.listing', { dataset: { item: String(it.id) }, class: open ? 'open' : '' },
    h('div.listing-row', clickable(open, () => { openItemId = open ? null : it.id; renderList(); }),
      h('span.store', null, it.store),
      h('span.price', null, it.priceCents !== null ? money(it.priceCents, it.currency) : it.lastCheckedAt ? '–' : 'Checking…'),
      it.wasPriceCents ? h('s.was', null, money(it.wasPriceCents)) : null,
      memberLine(it),
      unitLine(it, base),
      stockBadge(it), targetBadge(it), browseBadge(it), flagBadge(it), sellerLine(it), homeStoreLine(it), deliveryLine(it), purchaseLine(it),
      isCheapest ? h('span.badge.cheapest-badge', null, 'Cheapest') : null,
      it.paused ? h('span.badge.unknown', null, 'Paused') : null,
      it.stats?.note ? h('span.note', null, it.stats.note) : null,
      problemLine(it),
    ),
    open ? details(it, g, groupSize) : null);
}

function details(it: Item, g: Group, groupSize: number) {
  const msg = h('div', { role: 'status', 'aria-live': 'polite' });
  const fail = (e: unknown) => msg.replaceChildren(notice('error', errText(e)));
  const save = async (body: object, rerender = false) => {
    try {
      const u = await api.updateItem(it.id, body);
      items = items.map((x) => (x.id === u.id ? { ...u, spark: x.spark, stats: x.stats } : x));
      if (rerender) renderList();
    } catch (e) { fail(e); }
  };
  const anyDrop = h('input', { type: 'checkbox', checked: it.settings.alertAnyDrop, onchange: () => void save({ settings: { alertAnyDrop: anyDrop.checked } }) });
  const threshold = h('input', { type: 'number', min: '1', max: '90', step: '1', value: String(it.settings.dropThresholdPct), 'aria-label': 'Big drop threshold (%)' });
  threshold.addEventListener('change', () => {
    const v = Math.round(Number(threshold.value));
    if (!(v >= 1 && v <= 90)) { threshold.value = String(it.settings.dropThresholdPct); return; }
    void save({ settings: { dropThresholdPct: v } });
  });
  const back = h('input', { type: 'checkbox', checked: it.settings.alertBackInStock, onchange: () => void save({ settings: { alertBackInStock: back.checked } }) });
  const target = targetInput(it.settings.targetPriceCents, (c) => void save({ settings: { targetPriceCents: c } }, true));

  const browseOnly = h('input', { type: 'checkbox', checked: it.browseOnly, onchange: () => void save({ browseOnly: browseOnly.checked }, true) });
  const checkBtn = h('button', { hidden: it.browseOnly }, 'Check now');
  checkBtn.addEventListener('click', async () => {
    checkBtn.disabled = true; checkBtn.textContent = 'Checking…';
    msg.replaceChildren(notice('ok', 'Loading the page on the server. This can take up to a minute.'));
    try {
      const r = await api.checkNow(it.id);
      const st = r.check?.status ?? 'error';
      await load();
      renderList();
      const m = st === 'ok' ? notice('ok', `Checked: ${money(r.item.priceCents)} · ${STOCK_LABEL[r.item.stock]}`) : notice('error', `${STATUS_LABEL[st] ?? st}${r.check?.error ? `: ${r.check.error}` : ''}`);
      document.querySelector(`li.listing[data-item="${it.id}"] [role=status]`)?.replaceChildren(m);
    } catch (e) { fail(e); checkBtn.disabled = false; checkBtn.textContent = 'Check now'; }
  });
  const pause = it.browseOnly ? null : h('button', { onclick: () => void save({ paused: !it.paused }, true) }, it.paused ? 'Resume checks' : 'Pause checks');
  const del = h('button.danger', null, 'Delete');
  del.addEventListener('click', async () => {
    if (del.dataset.armed !== '1') { del.dataset.armed = '1'; del.textContent = 'Really delete?'; return; }
    try { await api.deleteItem(it.id); openItemId = null; await load(); renderList(); } catch (e) { fail(e); }
  });

  const flag = flagBlock(it, groupSize, {
    separate: async () => { try { await api.splitItem(it.id); openItemId = it.id; await load(); renderList(); scrollToOpen(); } catch (e) { fail(e); } },
    same: async () => { try { await api.setIdentityOk(it.id, true); await load(); renderList(); scrollToOpen(); } catch (e) { fail(e); } },
  });
  const bought = purchaseBlock(it, {
    buy: async (b) => { await api.addPurchase(it.id, b); await load(); renderList(); scrollToOpen(); },
    remove: async (id) => { try { await api.deletePurchase(id); await load(); renderList(); scrollToOpen(); } catch (e) { fail(e); } },
    pause: async () => { await save({ paused: true }, true); },
  });
  return h('div.details', null,
    flag,
    bought,
    h('div.settings', null,
      h('label', null, anyDrop, 'Alert on any price drop'), h('span'),
      h('label', null, 'Big-drop alert (high priority) at'), h('label', null, threshold, '%'),
      h('label', null, back, 'Alert when back in stock'), h('span'),
      h('label', null, 'Alert at or below (target)'), h('label', null, '$', target.el),
      h('label.wide', { title: 'For stores that block the server: the extension reads the page when you open it in Brave.' }, browseOnly, 'Only update when I visit (no server checks)'),
    ),
    it.stats?.summary ? h('div.stats', null, it.stats.note ? h('strong', null, `${it.stats.note}. `) : null, it.stats.summary) : null,
    seasonLine(it.stats),
    hintBlock(it, g, '#/price-match'),
    h('div.when', null, `${it.title} · ${whenText(it)}`),
    h('div.actions', null,
      checkBtn,
      h('a.button', { href: historyHref(g.id, it.id) }, 'History'),
      h('a.button', { href: it.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open page'),
      pause,
      h('span.spacer'),
      del),
    grouping(it, groupSize, msg),
    msg);
}

/** Group label for pickers: "Name (Store, Store)". */
const groupLabel = (x: Group) => `${x.name} (${x.items.map((i) => i.store).join(', ')})`;

/**
 * A product picker with its own confirm button, so a stray tap on a phone's
 * select can't regroup anything. Null when there's no other product.
 */
function picker(exclude: number, label: string, button: string, onPick: (groupId: number) => Promise<void>) {
  const others = groups.filter((x) => x.id !== exclude && x.items.length).sort((a, b) => a.name.localeCompare(b.name));
  if (!others.length) return null;
  const sel = h('select', { 'aria-label': label }, h('option', { value: '' }, `${label}…`), ...others.map((x) => h('option', { value: String(x.id) }, groupLabel(x))));
  const go = h('button', { disabled: true }, button);
  sel.addEventListener('change', () => { go.disabled = !sel.value; });
  go.addEventListener('click', async () => { go.disabled = true; await onPick(Number(sel.value)); go.disabled = !sel.value; });
  return h('div.picker', null, sel, go);
}

/** Listing → another product ("Same product as…" / "Move to…"), or out on its own ("Separate"). */
function grouping(it: Item, groupSize: number, msg: HTMLElement) {
  const fail = (e: unknown) => msg.replaceChildren(notice('error', errText(e)));
  const move = picker(it.groupId, groupSize > 1 ? 'Move to another product' : 'Same product as', groupSize > 1 ? 'Move' : 'Combine', async (gid) => {
    try { await api.updateItem(it.id, { groupId: gid }); openItemId = it.id; openGroupId = null; await load(); renderList(); scrollToOpen(); } catch (e) { fail(e); }
  });
  const separate = groupSize > 1 ? h('button', { title: 'Make this store its own product', onclick: async () => {
    try { await api.splitItem(it.id); openItemId = it.id; await load(); renderList(); scrollToOpen(); } catch (e) { fail(e); }
  } }, 'Separate') : null;
  if (!move && !separate) return null;
  return h('div.grouping', null,
    h('div.muted', null, groupSize > 1 ? 'This store is one of several for this product.' : 'Sold at another store you track? Combine them to compare prices on one graph.'),
    h('div.actions', null, move, separate));
}

/** Product-level: rename, and merge another product's stores into this one. */
function groupPanel(g: Group) {
  const msg = h('div', { role: 'status', 'aria-live': 'polite' });
  const fail = (e: unknown) => msg.replaceChildren(notice('error', errText(e)));
  const name = h('input', { type: 'text', value: g.name, 'aria-label': 'Product name' });
  const rename = h('button', null, 'Rename');
  rename.addEventListener('click', async () => {
    const v = name.value.trim(); if (!v || v === g.name) return;
    try { await api.renameGroup(g.id, v); await load(); renderList(); } catch (e) { fail(e); }
  });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') rename.click(); });
  const merge = picker(g.id, 'Merge another product into this one', 'Merge', async (other) => {
    try { await api.mergeGroups(g.id, other); openGroupId = g.id; await load(); renderList(); scrollToOpen(); } catch (e) { fail(e); }
  });
  return h('div.group-panel', null,
    h('div.picker', null, name, rename),
    g.lastFind ? h('div.actions', null, h('a.button', { href: `#/find?group=${g.id}` }, 'Search other stores again')) : null,
    autoFindField(g, findEveryDays(), async (on) => {
      try { await api.setAutoFind(g.id, on); await load(); renderList(); } catch (e) { fail(e); }
    }),
    merge,
    merge ? h('div.muted', null, 'Merging moves its stores here, keeping this name. Undo with Separate on a store.') : null,
    msg);
}

function scrollToOpen() {
  document.querySelector(openItemId ? `li.listing[data-item="${openItemId}"]` : `li.product[data-group="${openGroupId}"]`)?.scrollIntoView({ block: 'center' });
}

// ---------- add by URL ----------

function renderAdd(prefill = '') {
  const url = h('input', { type: 'url', required: true, placeholder: 'https://www.example.com.au/product…', value: prefill, 'aria-label': 'Product page URL', inputmode: 'url' });
  const go = h('button.primary', { type: 'submit' }, 'Read page');
  const out = h('div.add-result', { 'aria-live': 'polite' });
  const form = h('form.add', { onsubmit: async (e: Event) => {
    e.preventDefault();
    go.disabled = true; go.textContent = 'Reading…';
    out.replaceChildren(notice('ok', 'The server is loading the page in its browser. This can take up to a minute.'));
    try {
      const r = await api.extract(url.value.trim());
      await showExtract(r, out);
    } catch (x) { out.replaceChildren(notice('error', errText(x))); }
    finally { go.disabled = false; go.textContent = 'Read page'; }
  } },
    h('label.full', null, 'Paste a product page link'),
    h('div.add-row', null, url, go));
  shell(h('section.add-view', null, h('h1', null, 'Add a product'), form, out));
  url.focus();
}

async function showExtract(r: ExtractResponse, out: HTMLElement) {
  if (r.existing) {
    out.replaceChildren(notice('warn', 'You’re already tracking this page. ', h('a', { href: '#/', onclick: () => { openItemId = r.existing!.id; } }, 'Show it')));
    return;
  }
  const p = r.product;
  const usable = p && (r.status === 'ok' || (r.status === 'price_not_found' && p.stock === 'out_of_stock'));
  if (!p || !usable) {
    const why = STATUS_LABEL[r.status] ?? r.status;
    const hint = r.browseOnly ? `${r.store} blocks pricewatch’s server, but you can still track it: open the page in Brave and use the extension’s “Track this page”. Its price then updates whenever you visit.`
      : r.status === 'blocked' ? 'This store refuses the server’s browser. You can still track it from the extension (browse-only: its price updates when you visit).'
      : r.status === 'not_product' ? 'Open the product itself (not a category or search page) and copy that link.'
      : r.status === 'price_not_found' ? 'The page loaded but no price was found. It may not be for sale yet.'
      : 'Check the link and try again.';
    out.replaceChildren(notice('error', h('strong', null, why), h('div', null, hint), r.error ? h('div.muted', null, r.error) : ''));
    return;
  }
  let suggestions: Suggestion[] = [];
  try { suggestions = await api.suggest({ title: p.title ?? '', gtin: p.gtin ?? null, mpn: p.mpn ?? null, url: r.url }); } catch { /* suggestions are optional */ }
  out.replaceChildren(confirmForm(r, suggestions));
}

function confirmForm(r: ExtractResponse, suggestions: Suggestion[]) {
  const p = r.product!;
  const title = h('input', { type: 'text', value: p.title ?? '', 'aria-label': 'Name', required: true });
  const anyDrop = h('input', { type: 'checkbox', checked: true });
  const threshold = h('input', { type: 'number', min: '1', max: '90', step: '1', value: String(defaultThreshold), 'aria-label': 'Big drop threshold (%)' });
  const back = h('input', { type: 'checkbox', checked: true });
  const target = targetInput(null);
  // Keep Shopify-style variant URLs; otherwise the page's canonical URL.
  const url = /[?&]variant=/.test(r.url) ? r.url : p.canonicalUrl ?? r.url;
  const REASON = { gtin: 'same barcode', mpn: 'same model number', title: 'similar name' } as const;
  const strong = suggestions[0] && suggestions[0].reason !== 'title' && !suggestions[0].conflict ? suggestions[0].groupId : null;
  const radio = (value: string, checked: boolean, ...label: (Node | string | null)[]) =>
    h('label.choice', null, h('input', { type: 'radio', name: 'group', value, checked }), h('span', null, ...label));
  const choice = suggestions.length ? h('fieldset.choices', null, h('legend', null, 'Same product as one you track?'),
    ...suggestions.map((sg) => radio(String(sg.groupId), sg.groupId === strong, h('strong', null, sg.group.name), h('br'), h('span.muted', null, `${sg.group.items.map((i) => i.store).join(', ')} · ${REASON[sg.reason]}`), conflictLine(sg.conflict))),
    radio('', strong === null, 'No, a new product')) : null;
  const err = h('div');
  const go = h('button.primary', { type: 'submit' }, 'Track it');
  return h('form.confirm', { onsubmit: async (e: Event) => {
    e.preventDefault();
    go.disabled = true; go.textContent = 'Adding…';
    try {
      const pct = Number(threshold.value);
      const groupId = Number((choice?.querySelector('input:checked') as HTMLInputElement | null)?.value) || undefined;
      const item = await api.addItem({
        url, title: title.value.trim(), readTitle: p.title ?? undefined, store: r.store ?? undefined, priceCents: p.priceCents ?? null, memberPriceCents: p.memberPriceCents ?? null, wasPriceCents: p.wasPriceCents ?? null, stock: p.stock,
        currency: p.currency, imageUrl: p.imageUrl ?? null, gtin: p.gtin ?? null, mpn: p.mpn ?? null, sku: p.sku ?? null, brand: p.brand ?? null,
        settings: { alertAnyDrop: anyDrop.checked, dropThresholdPct: pct === defaultThreshold ? null : pct, alertBackInStock: back.checked, targetPriceCents: target.value() },
        groupId,
      });
      openItemId = item.id;
      filter = '';
      await load();
      location.hash = '#/';
    } catch (x) {
      go.disabled = false; go.textContent = 'Track it';
      err.replaceChildren(notice(x instanceof ApiError && x.kind === 'exists' ? 'warn' : 'error', errText(x)));
    }
  } },
    h('div.confirm-head', null,
      productImg(p.imageUrl),
      h('div', null,
        h('div', null, h('strong.price', null, money(p.priceCents, p.currency)), ' ', p.wasPriceCents ? h('s.was', null, money(p.wasPriceCents)) : ''),
        h('div', null, h('span', { class: `badge ${p.stock}` }, STOCK_LABEL[p.stock]), ' ', h('span.muted', null, r.store ?? '')))),
    h('label.full', null, 'Name', title),
    h('div.full.url', null, url),
    h('div.settings', null,
      h('label', null, anyDrop, 'Alert on any price drop'), h('span'),
      h('label', null, 'Big-drop alert (high priority) at'), h('label', null, threshold, '%'),
      h('label', null, back, 'Alert when back in stock'), h('span'),
      h('label', null, 'Alert at or below (target)'), h('label', null, '$', target.el)),
    choice,
    err,
    h('div.actions', null, h('a.button', { href: '#/' }, 'Cancel'), h('span.spacer'), go));
}

// ---------- compare ----------

const MAX_LINES = 8; // the chart palette's colours
const COMPARE_KEY = 'pricewatch.compare';

function renderCompare() {
  const live = groups.filter((g) => g.items.length);
  // Listings that may be a different item aren't compared until resolved.
  const own = (g: Group) => g.items.filter((i) => !i.identity?.flagged);
  const saved = new Set((localStorage.getItem(COMPARE_KEY) ?? '').split(',').map(Number).filter((id) => live.some((g) => g.id === id)));
  const lines = () => live.filter((g) => saved.has(g.id)).reduce((n, g) => n + own(g).length, 0);
  const go = h('a.button.primary', { href: '#' }, '');
  const count = h('span.muted');
  const boxes: { g: Group; box: HTMLInputElement }[] = [];
  const sync = () => {
    localStorage.setItem(COMPARE_KEY, [...saved].join(','));
    const n = lines();
    for (const { g, box } of boxes) box.disabled = !box.checked && n + own(g).length > MAX_LINES;
    go.textContent = saved.size ? `Show ${saved.size} on one chart` : 'Pick products to compare';
    go.setAttribute('aria-disabled', String(!saved.size));
    go.setAttribute('href', saved.size ? `/history.html?compare=${live.filter((g) => saved.has(g.id)).map((g) => g.id).join(',')}` : '#/compare');
    count.textContent = `${n} of ${MAX_LINES} lines`;
  };
  const rows = live.sort((a, b) => a.name.localeCompare(b.name)).map((g) => {
    const box = h('input', { type: 'checkbox', checked: saved.has(g.id), 'aria-label': g.name, onchange: () => { if (box.checked) saved.add(g.id); else saved.delete(g.id); sync(); } });
    boxes.push({ g, box });
    const cheapest = g.items.find((i) => i.id === g.cheapestItemId) ?? g.items[0]!;
    return h('li', null, h('label.compare-row', null, box,
      h('span.compare-name', null, h('strong', null, g.name), h('br'), h('span.muted', null, `${own(g).map((i) => i.store).join(', ')}${own(g).length > 1 ? ` · ${own(g).length} lines` : ''}${g.flagged ? ` · ${g.flagged} left out (may be a different item)` : ''}`)),
      h('span.price', null, cheapest.priceCents !== null ? money(cheapest.priceCents, cheapest.currency) : '–')));
  });
  sync();
  shell(h('section.compare', null,
    h('h1', null, 'Compare products'),
    h('p.muted', null, 'Tick products to see them on one chart, one line per store. Prices far apart? Switch the chart to % change.'),
    rows.length ? h('ul.compare-list', null, ...rows) : h('p.muted', null, 'Nothing tracked yet.'),
    h('div.actions.compare-go', null, count, h('span.spacer'),
      h('button', { onclick: () => { saved.clear(); for (const b of boxes) b.box.checked = false; sync(); } }, 'Clear'), go)));
}

// ---------- find at other stores ----------

const QUERY_LABEL = { mpn: 'model number', gtin: 'barcode', title: 'name' } as const;
const REASON_LABEL = { gtin: 'Same barcode', mpn: 'Same model number', title: 'Similar name' } as const;
const FLAG_LABEL = {
  price_far: 'Price far off: an accessory or a bundle?',
  variant: 'Different size or colour?',
  not_new: 'Ex-demo, refurbished or used?',
  unconfirmed: 'Couldn’t open the page: from the search results only',
} as const;

/** "under a minute", "about 12 minutes", "about 1 h 10 min". */
function duration(seconds: number): string {
  if (seconds < 60) return 'under a minute';
  const m = Math.round(seconds / 60);
  if (m < 60) return `about ${m} minute${m === 1 ? '' : 's'}`;
  return `about ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

/** The server's estimateSeconds, for the stores ticked before a find starts. */
function estimate(loads: number[], t: FindTiming): number {
  if (!loads.length) return 0;
  const most = Math.max(...loads);
  return Math.max(loads.reduce((a, b) => a + b, 0) * t.loadSeconds / t.concurrency, most * t.loadSeconds + (most - 1) * t.gapSeconds);
}

/** Pick the stores to search for a product, then start the find. */
async function renderFindStart(groupId: number) {
  shell(h('p.muted', null, 'Loading…'));
  let choices: Awaited<ReturnType<typeof api.findChoices>>;
  try { choices = await api.findChoices(groupId); } catch (e) {
    if (e instanceof ApiError && e.status === 404) { shell(notice('error', 'That product isn’t tracked any more.'), h('a.button', { href: '#/' }, 'Back to products')); return; }
    handle(e); return;
  }
  const g = groups.find((x) => x.id === groupId);
  const last = choices.last;
  const boxes: { id: string; box: HTMLInputElement; section: string; loads: number }[] = [];
  const eta = h('p.find-eta', { 'aria-live': 'polite' });
  const toggles: HTMLInputElement[] = [];
  const go = h('button.primary', { type: 'submit' }, '');
  const err = h('div');
  const sync = () => {
    const n = boxes.filter((b) => b.box.checked).length;
    go.textContent = n ? `Search ${n} store${n === 1 ? '' : 's'}` : 'Pick some stores';
    go.disabled = !n;
    eta.textContent = n ? `Estimated time: ${duration(estimate(boxes.filter((b) => b.box.checked).map((b) => b.loads), choices.timing))}` : '';
    for (const t of toggles) {
      const mine = boxes.filter((b) => b.section === t.dataset.section && !b.box.disabled);
      const on = mine.filter((b) => b.box.checked).length;
      t.checked = on > 0 && on === mine.length;
      t.indeterminate = on > 0 && on < mine.length;
    }
  };
  const fieldsets = choices.sections.map((sec) => {
    const toggle = h('input', { type: 'checkbox', dataset: { section: sec.id }, 'aria-label': `All of ${sec.label}` });
    toggle.addEventListener('change', () => { for (const b of boxes) if (b.section === sec.id && !b.box.disabled) b.box.checked = toggle.checked; sync(); });
    toggles.push(toggle);
    return h('fieldset.store-section', null,
      h('legend', null, h('label', null, toggle, sec.label)),
      sec.optIn ? h('p.muted.opt-in-note', null, `Ticked only for products already listed at ${sec.stores.length > 1 ? 'one of these stores' : 'this store'}${sec.alsoFor.length ? ` or ${sec.alsoFor.join(' or ')}` : ''}.`) : null,
      ...sec.stores.map((st) => {
        const box = h('input', { type: 'checkbox', checked: st.checked, disabled: st.inGroup, name: 'store', value: st.id, onchange: sync });
        boxes.push({ id: st.id, box, section: sec.id, loads: st.loads });
        return h('label.store-choice', { class: st.inGroup ? 'muted' : '' }, box, st.name, st.inGroup ? ' (tracked)' : '');
      }));
  });
  sync();
  const busy = last && (last.status === 'queued' || last.status === 'running');
  shell(h('section.find-view', null,
    h('h1', null, 'Find at other stores'),
    g ? h('p', null, h('strong', null, g.name)) : null,
    busy ? notice('warn', 'Already searching for this product. ', h('a', { href: `#/find/${last!.id}` }, 'See progress')) : null,
    last && !busy ? h('p.muted', null, `Last searched ${ago(last.finishedAt ?? last.createdAt)}. `, h('a', { href: `#/find/${last.id}` }, 'See those results')) : null,
    h('form.find-start', { onsubmit: async (e: Event) => {
      e.preventDefault();
      go.disabled = true; go.textContent = 'Starting…';
      try {
        const f = await api.startFind(groupId, boxes.filter((b) => b.box.checked).map((b) => b.id));
        await load();
        location.hash = `#/find/${f.id}`;
      } catch (x) { err.replaceChildren(notice('error', errText(x))); sync(); }
    } },
      ...fieldsets,
      h('p.muted', null, 'This runs in the background: one search per store, then the best matches are opened to check their barcode and price. Each store is visited politely, a minute apart, so it takes a while. You’ll get an alert when it’s done. Nothing is tracked until you tick it.'),
      eta,
      err,
      h('div.actions', null, h('a.button', { href: '#/' }, 'Cancel'), h('span.spacer'), go))));
}

/** Ticked results per find, kept while the page refreshes. */
const ticked = new Map<number, Set<number>>();
let findTimer: ReturnType<typeof setTimeout> | undefined;

async function renderFind(id: number, again = false) {
  clearTimeout(findTimer);
  if (!again) shell(h('p.muted', null, 'Loading…'));
  let f: Find;
  try { f = await api.find(id); } catch (e) {
    if (e instanceof ApiError && e.status === 404) { shell(notice('error', 'That search is gone (its product was deleted or merged).'), h('a.button', { href: '#/' }, 'Back to products')); return; }
    if (again) { findTimer = setTimeout(() => void renderFind(id, true), 10_000); return; } // a blip while polling: keep the page
    handle(e); return;
  }
  if (route() !== `find/${id}`) return; // the user moved on while it loaded
  const view = document.querySelector<HTMLElement>(`section.find-view[data-find="${id}"]`);
  const json = JSON.stringify(f);
  if (!view || view.dataset.json !== json) {
    const next = findView(f);
    next.dataset.json = json;
    if (view) view.replaceWith(next); else shell(next);
    // A finished find may have changed the product card ("Found at other stores").
    if (view && !(f.status === 'queued' || f.status === 'running')) void load().catch(() => {});
  }
  if (f.status === 'queued' || f.status === 'running') findTimer = setTimeout(() => void renderFind(id, true), 3000);
}

function findView(f: Find): HTMLElement {
  const sel = ticked.get(f.id) ?? new Set<number>();
  ticked.set(f.id, sel);
  for (const r of f.results) if (r.trackedItemId !== null) sel.delete(r.id);
  const running = f.status === 'queued' || f.status === 'running';
  const msg = h('div', { role: 'status', 'aria-live': 'polite' });
  const go = h('button.primary', { type: 'submit' }, '');
  const sync = () => { go.textContent = sel.size ? `Track ${sel.size} ticked` : 'Tick listings to track'; go.disabled = !sel.size; };
  const trackable = f.results.filter((r) => r.trackedItemId === null);
  sync();

  const left = f.etaSeconds !== null ? `${duration(f.etaSeconds)} left` : '';
  const status = f.status === 'queued' ? `Waiting for another search to finish, then ${left.replace(/ left$/, '')}`
    : f.status === 'running' ? `Searching… ${f.progress.done} of ${f.progress.total} stores done · ${left}`
    : f.status === 'cancelled' ? `Stopped after ${f.progress.done} of ${f.progress.total} stores`
    : `Searched ${f.progress.total} store${f.progress.total === 1 ? '' : 's'} ${ago(f.finishedAt)}`;
  const cancel = running ? h('button', { onclick: async () => {
    try { await api.cancelFind(f.id); void renderFind(f.id, true); } catch (e) { msg.replaceChildren(notice('error', errText(e))); }
  } }, 'Stop searching') : null;

  const view: HTMLElement = h('section.find-view', { dataset: { find: String(f.id) } },
    h('div.toolbar', null, h('h1', null, 'Other stores'), h('span.spacer'), cancel),
    h('p', null, h('strong', null, f.groupName)),
    f.auto ? h('p.muted.auto-note', null, `An automatic search (every ${findEveryDays() ?? 30} days). It only alerts when it finds a listing no earlier search turned up.`) : null,
    h('div.find-status', null,
      running ? h('progress', { max: String(f.progress.total), value: String(f.progress.done), 'aria-label': 'Stores searched' }) : null,
      h('span', null, status)),
    f.results.length ? h('form.found', { onsubmit: async (e: Event) => {
      e.preventDefault();
      go.disabled = true; go.textContent = 'Adding…';
      try {
        const r = await api.trackFound(f.id, [...sel]);
        sel.clear();
        await load();
        const next = findView(r.find);
        next.dataset.json = JSON.stringify(r.find);
        next.querySelector('[role=status]')!.replaceChildren(notice('ok', `Added ${r.added.length} store${r.added.length === 1 ? '' : 's'} to ${r.group.name}. Each is checked within a few minutes. `, h('a', { href: '#/' }, 'Back to products')));
        view.replaceWith(next);
      } catch (x) { msg.replaceChildren(notice('error', errText(x))); sync(); }
    } },
      h('ul.found-list', { 'aria-label': 'Listings found' }, ...f.results.map((r) => foundRow(r, sel, sync, unitBaseFor(f.results)))),
      trackable.length ? h('div.actions', null, h('span.muted', null, 'Ticked listings join this product, with the usual alert settings.'), h('span.spacer'), go) : null)
      : h('p.empty', null, running ? 'Nothing yet. Results appear here as stores are searched.' : 'No matching listings found at the stores searched.'),
    msg,
    h('details.find-stores', { open: running ? true : undefined }, h('summary', null, 'Stores searched'),
      h('ul', null, ...f.stores.map(storeLine))),
    running ? null : h('div.actions', null, h('a.button', { href: `#/find?group=${f.groupId}` }, 'Search again'), h('a.button', { href: '#/' }, 'Back to products')));
  return view;
}

function foundRow(r: FindResult, sel: Set<number>, sync: () => void, base: ReturnType<typeof unitBaseFor> = null) {
  const tracked = r.trackedItemId !== null;
  const box = h('input', { type: 'checkbox', checked: sel.has(r.id), disabled: tracked, 'aria-label': `Track ${r.store}: ${r.title}` });
  box.addEventListener('change', () => { if (box.checked) sel.add(r.id); else sel.delete(r.id); sync(); });
  return h('li', { class: `found ${r.match}`, dataset: { result: String(r.id) } },
    h('label.found-row', null, box,
      productImg(r.imageUrl),
      h('span.found-main', null,
        h('span.found-top', null,
          h('strong.store', null, r.store),
          h('span.price', null, r.priceCents !== null ? money(r.priceCents, r.currency) : '–'),
          r.wasPriceCents ? h('s.was', null, money(r.wasPriceCents)) : null,
          unitLine(r, base),
          r.stock !== 'unknown' ? h('span', { class: `badge ${r.stock}` }, STOCK_LABEL[r.stock]) : null,
          h('span', { class: `badge match ${r.match}` }, REASON_LABEL[r.reason])),
        h('span.found-title', null, r.title),
        ...r.flags.map((fl) => h('span.flag', null, FLAG_LABEL[fl])),
        tracked ? null : conflictLine(r.conflict),
        tracked ? h('span.muted', null, r.trackedHere ? 'Tracking it for this product.' : 'Already tracked (another product).') : null)),
    h('a.found-open', { href: r.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open page'));
}

function storeLine(s: FindStore) {
  const how = s.queryKind ? ` by ${QUERY_LABEL[s.queryKind]}` : '';
  const text = s.status === 'pending' ? 'waiting'
    : s.status === 'searching' ? `searching${how}…`
    : s.status === 'done' ? `found (searched${how})`
    : s.status === 'not_found' ? `no match (searched${how})`
    : `couldn’t search${s.error ? `: ${s.error}` : ''}`;
  return h('li', { class: `store-line ${s.status}` }, h('span.store', null, s.store), h('span.muted', null, text));
}

// ---------- alerts ----------

// ---------- price-match policies ----------

const offerLabel = (p: Policy) => (p.kind === 'beat' ? `Beats by ${p.pct}%` : KIND_LABEL[p.kind]);
const OFFERS = ['beat', 'beat_unstated', 'match', 'may_match'];

/** What each store says it does, where that was read and when: the facts behind the hints. */
async function renderSettings() {
  shell(h('p.muted.loading', null, 'Loading…'));
  let loc, homes, programs, saleInfo;
  try { [loc, homes, programs, saleInfo] = await Promise.all([api.location(), api.homeStores(), api.memberships(), api.sales()]); } catch (e) { handle(e); return; }
  if (route() !== 'settings') return;
  const postcode = h('input', { name: 'postcode', inputmode: 'numeric', pattern: '\\d{4}', maxlength: 4, required: true, autocomplete: 'postal-code', value: loc?.postcode ?? '' }) as HTMLInputElement;
  const suburb = h('input', { name: 'suburb', maxlength: 40, required: true, autocomplete: 'address-level2', value: loc?.suburb ?? '' }) as HTMLInputElement;
  const msg = h('div');
  const save = async (next: { postcode: string; suburb: string } | null) => {
    try {
      const saved = await api.setLocation(next);
      msg.replaceChildren(notice('ok', saved ? `Saved: ${saved.suburb} ${saved.postcode} (${saved.state}).` : 'Cleared.'));
      if (!saved) { postcode.value = ''; suburb.value = ''; }
    } catch (e) { msg.replaceChildren(notice('error', errText(e))); }
  };
  shell(
    h('h1', null, 'Settings'),
    h('section.settings-page', null,
      h('h2', null, 'Your location'),
      h('p', null, 'Used to list the stores in your state (Home stores, below) and to work out delivery costs. It stays on your pricewatch server: it isn’t sent to any store, and alerts never mention it.'),
      h('form.location', { onsubmit: (e: Event) => { e.preventDefault(); void save({ postcode: postcode.value.trim(), suburb: suburb.value.trim() }); } },
        h('label', null, 'Postcode ', postcode), h('label', null, 'Suburb ', suburb),
        h('button.primary', { type: 'submit' }, 'Save'),
        loc ? h('button.link', { type: 'button', onclick: () => void save(null) }, 'Clear') : null),
      msg),
    homeStoresSection(homes),
    membershipsSection(programs),
    saleCheckingSection(saleInfo),
  );
}

function saleCheckingSection(s: SalesInfo) {
  const msg = h('div');
  const on = h('input', { type: 'checkbox', name: 'sale-checking', checked: s.checking.enabled ? true : null }) as HTMLInputElement;
  const choices = [1, 2, 3, 4].filter((x) => x < s.usualHours);
  const hours = h('select', { name: 'sale-hours', 'aria-label': 'Hours between checks during a sale' },
    ...choices.map((x) => h('option', { value: String(x), selected: x === s.checking.hours ? true : null }, x === 1 ? 'every hour' : `every ${x} hours`))) as HTMLSelectElement;
  const save = async () => {
    try {
      const v = await api.setSaleChecking({ enabled: on.checked, hours: Number(hours.value) });
      msg.replaceChildren(notice('ok', v.enabled ? `Saved: every ${v.hours === 1 ? 'hour' : `${v.hours} hours`} during sales.` : `Saved: sales are checked like any other time (every ${s.usualHours} hours).`));
    } catch (e) { msg.replaceChildren(notice('error', errText(e))); }
  };
  on.addEventListener('change', () => void save());
  hours.addEventListener('change', () => void save());
  const fmt = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-AU', { timeZone: 'UTC', day: 'numeric', month: 'short' });
  return h('section.settings-page', null,
    h('h2', null, 'Sale-week checking'),
    h('p', null, `During Boxing Day (23 Dec to 4 Jan; Myer to 10 Jan), Black Friday (from 12 days before to 2 days after Cyber Monday), EOFY (31 May to 30 June) and Prime Day (Amazon only), listings at the stores having the sale are checked more often than every ${s.usualHours} hours. Next: ${s.next.name}, ${fmt(s.next.start)} to ${fmt(s.next.end)}.`),
    h('label.program', null, on, h('span', null, 'Check more often during sales: ', hours)),
    msg);
}

function membershipsSection(programs: MemberProgram[]) {
  const msg = h('div');
  const boxes: HTMLInputElement[] = [];
  const row = (p: MemberProgram) => {
    const box = h('input', { type: 'checkbox', name: p.id, checked: p.member ? true : null, onchange: async () => {
      try {
        await api.setMemberships(boxes.filter((b) => b.checked).map((b) => b.name));
        msg.replaceChildren(notice('ok', box.checked ? `Saved: you’re in ${p.name}.` : `Saved: not in ${p.name}.`));
      } catch (e) { msg.replaceChildren(notice('error', errText(e))); }
    } }) as HTMLInputElement;
    boxes.push(box);
    return h('label.program', null, box, h('span', null, p.name, p.note ? h('span.muted', null, ` · ${p.note}`) : null));
  };
  return h('section.settings-page', null,
    h('h2', null, 'Member programs'),
    h('p', null, 'Tick the programs you’re in. Where a store shows a member price, it becomes your price there: drops, targets, the cheapest store, history and the weekly summary use it, marked “member price”. Price-match hints still use the price everyone pays (stores exclude member prices). Member delivery offers apply too. This stays on your server.'),
    h('div.programs', null, ...programs.map(row)),
    msg);
}

function homeStoresSection(homes: HomeStores) {
  const msg = h('div');
  const row = (c: HomeStoreChain) => {
    const opt = (s: { id: string; name: string }) => h('option', { value: s.id, selected: s.id === c.choice ? true : null }, s.name);
    const states = [...new Set(c.stores.map((s) => s.state))].sort();
    const select = h('select', { name: c.id, onchange: async () => {
      const id = select.value || null;
      try {
        await api.setHomeStore(c.id, id);
        const name = c.stores.find((s) => s.id === id)?.name;
        msg.replaceChildren(notice('ok', name ? `${c.name}: ${name}. Its listings are checked again shortly.` : `${c.name}: no home store.`));
      } catch (e) { msg.replaceChildren(notice('error', errText(e))); }
    } },
      h('option', { value: '' }, 'None'),
      ...(homes.state ? c.stores.map(opt) : states.map((st) => h('optgroup', { label: st }, ...c.stores.filter((s) => s.state === st).map(opt))))) as HTMLSelectElement;
    return h('label', null, h('span', null, c.name), select);
  };
  return h('section.settings-page', null,
    h('h2', null, 'Home stores'),
    h('p', null, 'Pick your store at these chains and their listings show stock there (“At <store>: in stock”) next to the online stock. pricewatch sets the store the way the store’s own “choose a store” does; your location isn’t sent. Alerts never name your store.'),
    homes.state ? null : h('p.muted', null, 'Set your location above to list only the stores in your state.'),
    h('div.home-stores', null, ...homes.chains.map(row)),
    msg,
    h('p.muted', null, 'Not offered: IKEA (its site always picks the store nearest to where it thinks the server is), Bunnings (its store stock isn’t available to the server), and stores whose page shows no store stock.'));
}

async function renderPolicies() {
  shell(h('p.muted.loading', null, 'Loading…'));
  let data;
  try { data = await api.policies(); } catch (e) { handle(e); return; }
  if (route() !== 'price-match') return;
  const offering = data.policies.filter((p) => OFFERS.includes(p.kind));
  const rest = data.policies.filter((p) => !OFFERS.includes(p.kind));
  const card = (p: Policy) => h('li.policy', { dataset: { store: p.domain } },
    h('div.policy-head', null, h('strong', null, p.store), h(`span.badge.pm-kind.${p.kind}`, null, offerLabel(p))),
    h('p', null, p.summary),
    p.claim ? h('p', null, h('strong', null, 'How: '), p.claim) : null,
    p.conditions?.length ? h('ul', null, ...p.conditions.map((c) => h('li', null, c))) : null,
    h('p.muted', null,
      p.source ? h('a', { href: p.source, target: '_blank', rel: 'noopener noreferrer' }, OFFERS.includes(p.kind) ? 'Policy page' : 'Page checked') : 'No page',
      ` · read ${readDate(p.checked)}${p.pageDated ? ` · the page says “last updated ${p.pageDated}”` : ''}`));
  shell(
    h('h1', null, 'Price-match policies'),
    h('p', null, `When a product you track at one of these stores is cheaper at another, in stock and read in the last ${data.freshDays} days, pricewatch shows a hint: on the store’s listing, on the product, and in drop and target alerts. Each policy below was read from the store’s own page on the date shown.`),
    notice('warn', h('strong', null, 'Hints, not promises. '), 'Stores change these policies and decide each claim on the day: they check the model number, stock, delivery cost and their exclusions. pricewatch can’t see clearance or bundles, and knows the seller only where the page says (Amazon, Myer Marketplace).'),
    h('h2', null, 'Stores that match or beat'),
    h('ul.policies', null, ...offering.map(card)),
    h('h2', null, 'No hints from these'),
    h('p.muted', null, 'They’re still compared as the cheaper store: a hint can name them as the price to show.'),
    h('ul.policies', null, ...rest.map(card)),
    data.delivery ? deliverySection(data.delivery.rules) : null,
    data.afterPurchase ? afterSection(data.afterPurchase) : null,
  );
}

/** Standard delivery per store: what the listings' "+$9.95 delivery" lines come from. */
function deliverySection(rules: DeliveryRule[]) {
  const rule = (r: DeliveryRule) => {
    const over = r.freeOverCents !== undefined ? `free on orders ${r.orMore ? `of ${money(r.freeOverCents)} or more` : `over ${money(r.freeOverCents)}`}` : '';
    const fee = r.feeCents != null ? money(r.feeCents) : null;
    const base = r.kind === 'free' ? 'Free' : r.kind === 'included' ? 'Included in the price'
      : r.kind === 'flat' ? fee! : r.kind === 'threshold' ? `${fee ?? 'Fee not published'}; ${over}` : r.kind === 'from' ? `From ${fee}`
      : r.kind === 'checkout' ? 'Worked out at checkout' : 'Not found on its pages';
    return `${base}${r.metro ? ' (metro)' : ''}`;
  };
  const order = ['free', 'included', 'threshold', 'flat', 'from', 'checkout', 'unknown'];
  const row = (r: DeliveryRule) => h('tr', { dataset: { store: r.domain } },
    h('th', { scope: 'row' }, r.store),
    h('td', null, rule(r), r.note ? h('div.muted', null, r.note) : null, r.freeCollect ? h('div', null, 'Free click & collect') : null),
    h('td', null, r.members?.length ? r.members.map((m) => `${m.program}: ${m.text}`).join('; ') : '–'),
    h('td.muted', null, r.source ? h('a', { href: r.source, target: '_blank', rel: 'noopener noreferrer' }, 'Page') : 'Product pages', ` · read ${readDate(r.checked)}`));
  return h('section.delivery-rules', null,
    h('h2', { id: 'delivery' }, 'Delivery'),
    h('p', null, 'Standard home delivery, from each store’s own delivery page. Listings show it for that item on its own: a bigger order can reach the free-delivery amount. Price-match hints add it where the store’s policy compares prices with delivery. Member offers are shown but not applied yet.'),
    h('div.table-wrap', null, h('table.delivery-table', null,
      h('thead', null, h('tr', null, h('th', null, 'Store'), h('th', null, 'Standard delivery'), h('th', null, 'Members'), h('th', null, 'Source'))),
      h('tbody', null, ...[...rules].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.store.localeCompare(b.store)).map(row)))));
}

/** What each store offers once you've bought: shown with "I bought this" and in its alerts. */
function afterSection(a: AfterPurchasePolicies) {
  const fmt = (md: string) => { const [m, d] = md.slice(-5).split('-').map(Number); return new Date(2000, m! - 1, d!).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }); };
  const cmText = (p: AfterPolicy) => {
    const c = p.changeOfMind;
    const base = c.kind === 'days' ? `${c.days} days${c.fromDelivery ? ' from delivery' : ''}` : c.kind === 'no_limit' ? 'No time limit stated' : c.kind === 'none' ? 'No change-of-mind returns' : 'Not found on its pages';
    const ext = (c.extensions ?? []).map((x) => `${x.yearly ? 'every year, ' : ''}bought ${fmt(x.from)}–${fmt(x.to)}${x.yearly ? '' : ` ${x.to.slice(0, 4)}`}: ${x.days ? `${x.days} days` : `until ${fmt(x.until!)}`}`);
    return [base, ...ext, ...(c.brandDays ?? []).map((b) => `${b.brand}: ${b.days} days`), c.note].filter(Boolean).join('; ');
  };
  const row = (p: AfterPolicy) => h('tr', { dataset: { store: p.domain } },
    h('th', { scope: 'row' }, p.store),
    h('td', null, cmText(p), p.changeOfMind.conditions.length ? h('div.muted', null, p.changeOfMind.conditions.join('; ')) : null,
      p.changeOfMind.refundsLesser ? h('div', null, 'Refunds the lesser of the price paid and today’s price: a return can’t recover a drop.') : null,
      p.changeOfMind.marketplaceToSeller ? h('div.muted', null, 'Marketplace sellers’ items: the seller’s own policy.') : null),
    h('td', null, p.priceGuarantee ? `${p.priceGuarantee.text}, within ${p.priceGuarantee.days} days (${p.priceGuarantee.requires})` : '–'),
    h('td.muted', null, h('a', { href: p.source, target: '_blank', rel: 'noopener noreferrer' }, 'Page'), ` · read ${readDate(p.checked)}${p.pageDated ? ` · dated ${p.pageDated}` : ''}`));
  return h('section.after', null,
    h('h2', { id: 'after' }, 'After you buy'),
    h('p', null, `Mark a listing “I bought this” and pricewatch alerts you when its price drops below what you paid while the store would still take it back, saying what the store offers. With no time limit stated it watches for ${a.noLimitWatchDays} days; where the policy wasn’t found (or a marketplace seller’s own applies), ${a.notFoundWatchDays} days. A drop elsewhere is mentioned only where the store covers that after you buy.`),
    h('div.table-wrap', null, h('table.after-table', null,
      h('thead', null, h('tr', null, h('th', null, 'Store'), h('th', null, 'Change-of-mind returns'), h('th', null, 'Price drop after you buy'), h('th', null, 'Source'))),
      h('tbody', null, ...a.policies.map(row)))));
}

// ---------- the week ----------

const DAY_NAME: Record<string, string> = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };

/** What the weekly summary alert says (or would), for the last 7 (14, 30) days. */
async function renderSummary(days: number) {
  shell(h('p.muted.loading', null, 'Loading…'));
  let r, past;
  try { [r, past] = await Promise.all([api.summary(days), api.saleReports().catch(() => null)]); } catch (e) { handle(e); return; }
  if (route() !== 'summary') return;
  const s = r.summary, sch = r.schedule;
  const show = (it: SummaryEntry) => h('a', { href: '#/', onclick: () => { openItemId = it.itemId; } }, it.name);
  const section = <T>(id: string, head: string, list: T[], row: (x: T) => (Node | string | null)[]) => (list.length
    ? h('section.week-part', { dataset: { part: id } }, h('h2', null, `${head} (${list.length})`), h('ul', null, ...list.map((x) => h('li', null, ...row(x)))))
    : null);
  const dayPick = h('select', { 'aria-label': 'Period', onchange: (e: Event) => { location.hash = `#/summary?days=${(e.target as HTMLSelectElement).value}`; } },
    ...[7, 14, 30].map((d) => h('option', { value: String(d), selected: d === days }, `Last ${d} days`)));
  shell(
    h('div.toolbar', null, h('h1', null, days === 7 ? 'This week' : `The last ${days} days`), h('span.spacer'), dayPick),
    sch ? h('p.muted.week-when', null, sch.on
      ? `The weekly summary alert goes out every ${DAY_NAME[sch.day] ?? sch.day} at ${sch.time} (${sch.timeZone}) when there’s something to say${sch.nextAt ? `; next ${new Date(sch.nextAt).toLocaleString('en-AU', { timeZone: sch.timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}. This page is the same summary, any time.`
      : 'The weekly summary alert is off (SUMMARY=off). This page still shows the summary.') : null,
    s.health.ok ? null : notice('warn', ...s.health.lines.map((l) => h('div', null, l))),
    s.empty ? h('p.empty', null, 'A quiet week: no drops, lows, restocks, finds, sales coming up or problems.') : null,
    section('drops', 'Price drops', s.drops, (e) => [show(e), ` at ${e.store}: `, h('s.was', null, money(e.fromCents)), ' ', h('strong', null, money(e.priceCents)), ` (−${e.pct}%)`, e.note ? h('span.note', null, ` ${e.note}`) : null]),
    section('lows', 'At a low', s.lows, (e) => [show(e), ` at ${e.store}: `, h('strong', null, money(e.priceCents)), h('span.note', null, ` ${e.note}`)]),
    section('back', 'Back in stock', s.backInStock, (e) => [show(e), ` at ${e.store}: ${money(e.priceCents)}`]),
    section('finds', 'Found at other stores', s.finds, (f) => [h('a', { href: `#/find/${f.findId}` }, f.name), `: ${f.stores} store${f.stores === 1 ? '' : 's'} not tracked yet${f.cheapestCents !== null ? `, from ${money(f.cheapestCents)} at ${f.cheapestStore}` : ''}${f.auto ? ' (automatic search)' : ''}`]),
    section('soon', 'Sales coming up', s.soon ?? [], (e) => [show(e), ` at ${e.store}: ${e.season} · `, h('strong', null, e.startsIn! <= 0 ? 'on now' : `from ${new Date(`${e.startsOn}T00:00:00Z`).toLocaleDateString('en-AU', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })}`)]),
    section('bought', 'Since you bought', s.bought ?? [], (e) => [show(e), ` at ${e.store}: `, e.priceCents !== null ? h('strong', null, money(e.priceCents)) : '', e.priceCents !== null ? ' now, ' : '', `paid ${money(e.paidCents!)} on ${new Date(`${e.boughtOn}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })} · ${e.returns}${e.endsSoon ? ' (ends this week)' : ''}`]),
    section('check', 'Check these: maybe a different item', s.check ?? [], (e) => [show(e), ` at ${e.store}: ${e.reason}`]),
    section('failing', 'Not checking', s.failing, (e) => [show(e), ` at ${e.store}: ${e.error ?? 'failing'} · ${e.lastOkAt ? `last worked ${ago(e.lastOkAt)}` : 'never worked'}`]),
    s.health.ok ? h('p.muted', null, ...s.health.lines) : null,
    past ? pastSales(past.reports, past.next) : null,
  );
}

// ---------- after-sale reports ----------

const VERDICT: Record<SaleVerdict, { head: string; badge: string }> = {
  new_low: { head: 'New lows', badge: 'New low' },
  matched_low: { head: 'Back to an earlier low', badge: 'Earlier low' },
  dropped: { head: 'Dropped, not to a low', badge: 'Dropped' },
  went_up: { head: 'Went up', badge: 'Went up' },
  no_change: { head: 'No change', badge: 'No change' },
  added: { head: 'Added during the sale', badge: 'Added' },
};
const ORDER: SaleVerdict[] = ['new_low', 'matched_low', 'dropped', 'went_up', 'no_change', 'added'];
const shortDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-AU', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const countsText = (c: Record<SaleVerdict, number>) => ORDER.filter((v) => c[v]).map((v) => `${c[v]} ${VERDICT[v].badge.toLowerCase()}`).join(' · ') || 'nothing tracked at its stores';

function pastSales(reports: SaleReportHead[], next: { name: string; start: string; end: string }) {
  const due = new Date(Date.parse(`${next.end}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return h('section.week-part.past-sales', { dataset: { part: 'past-sales' } },
    h('h2', null, 'Past sales'),
    reports.length
      ? h('ul', null, ...reports.map((r) => h('li', null, h('a', { href: `#/sale/${r.key}` }, `${r.name} ${r.year}`), ` (${shortDay(r.start)} to ${shortDay(r.end)}): ${countsText(r.counts)}`)))
      : null,
    h('p.muted', null, `${reports.length ? 'Next' : 'The first'} report: ${next.name}, on ${shortDay(due)} at 6 pm, saying how each listing did.`));
}

async function renderSaleReport(key: string) {
  shell(h('p.muted.loading', null, 'Loading…'));
  let r: SaleReport;
  try { r = await api.saleReport(key); } catch (e) { handle(e); return; }
  const show = (l: SaleReport['lines'][number]) => h('a', { href: '#/', onclick: () => { openItemId = l.itemId; } }, l.name);
  const row = (l: SaleReport['lines'][number]) => h('li', { dataset: { item: String(l.itemId) } },
    show(l), ` at ${l.store}: `,
    l.beforeCents !== null && l.lowCents !== l.beforeCents ? h('s.was', null, money(l.beforeCents)) : null,
    l.beforeCents !== null && l.lowCents !== l.beforeCents ? ' ' : null,
    h('strong', null, money(l.lowCents)),
    l.lowCents !== l.beforeCents ? ` on ${shortDay(l.lowOn)}` : '',
    l.member ? h('span.muted', null, ' member price') : null,
    l.verdict === 'dropped' && l.priorLowCents !== null ? h('span.note', null, ` (lowest before: ${money(l.priorLowCents)})`) : null,
    l.nowCents !== null ? h('span.muted', null, ` · ${money(l.nowCents)} now`) : null,
    l.cheaperNow ? ' ' : null,
    l.cheaperNow ? h('span.badge.in_stock', null, 'Cheaper now') : null,
    l.stillOnUntil ? h('span.muted', null, ` · still on until ${shortDay(l.stillOnUntil)}`) : null);
  shell(
    h('div.toolbar', null, h('h1', null, `${r.name} ${r.year}`), h('span.spacer'), h('a.button', { href: '#/summary' }, 'Back to the week')),
    h('p.muted', null, `${shortDay(r.start)} to ${shortDay(r.end)}. Each listing’s lowest price during the sale, against its last price before it and the lowest pricewatch saw before. Your price (member prices where you’re a member). Built ${new Date(r.builtAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}; it doesn’t change later.`),
    r.lines.length ? null : h('p.empty', null, 'Nothing was tracked at the stores having this sale.'),
    ...ORDER.map((v) => {
      const list = r.lines.filter((l) => l.verdict === v);
      return list.length ? h('section.week-part', { dataset: { part: v } }, h('h2', null, `${VERDICT[v].head} (${list.length})`), h('ul', null, ...list.map(row))) : null;
    }));
}

async function renderAlerts() {
  shell(h('p.muted', null, 'Loading…'));
  try {
    const alerts = await api.alerts(100);
    const ICON: Record<string, string> = { drop: '📉', big_drop: '💸', target: '🎯', back_in_stock: '📦', bought_drop: '💰', broken: '⚠️', found: '🔍', unwell: '🚨', recovered: '✅', backup_failed: '💾', summary: '🗓️', sale_start: '🏷️', sale_report: '📊', test: '🔔' };
    status = await api.status().catch(() => status);
    shell(serverPanel(), h('section.alerts', null,
      h('div.toolbar', null, h('h1', null, 'Recent alerts'), h('span.spacer'),
        h('button', { onclick: async (e: Event) => {
          const b = e.currentTarget as HTMLButtonElement; b.disabled = true;
          try { await api.testAlert(); b.textContent = 'Sent'; void renderAlerts(); } catch (x) { b.textContent = errText(x); }
        } }, 'Send a test alert')),
      alerts.length ? h('ul.alert-list', null, ...alerts.map((a) => h('li', { class: a.priority === 'high' ? 'high' : '' },
        h('div.alert-title', null, `${ICON[a.kind] ?? '•'} `, a.kind === 'found' && a.url?.includes('#/find/') ? h('a', { href: `#/find/${a.url.split('#/find/')[1]}` }, a.title)
          : a.kind === 'summary' ? h('a', { href: '#/summary' }, a.title)
          : a.url ? h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer' }, a.title) : a.title),
        h('div.alert-msg', null, a.message),
        h('div.muted', null, `${new Date(a.sentAt).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })}${a.delivered ? '' : ` · not delivered yet${a.error ? ` (${a.error})` : ''}`}`))))
        : h('p.muted', null, 'No alerts yet.')));
  } catch (e) { handle(e); }
}

const when = (iso: string) => new Date(iso).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' });
const size = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

/** How the server itself is doing: the watchdog, and backups (with "Back up now"). */
function serverPanel() {
  const hl = status?.health;
  const bk = status?.backup;
  if (!hl && !bk) return null;
  const msg = h('div', { role: 'status', 'aria-live': 'polite' });
  const backupLines = (b: BackupStatus): Node[] => [
    h('div', null, h('strong', null, 'Last backup: '), b.last ? `${when(b.last.at)} · ${size(b.last.bytes)}` : 'none yet'),
    b.last ? h('div.muted.mono', null, b.last.file) : null,
    b.error ? notice('error', h('strong', null, `Failed ${when(b.error.at)}: `), b.error.error) : null,
    h('div.muted', null, b.enabled ? `Next: ${when(b.nextAt!)} · keeps the newest ${b.keep} in the backups folder` : 'Nightly backups are off (BACKUP_KEEP=0).'),
  ].filter((n): n is HTMLDivElement => n !== null);
  const lines = h('div.backup-lines', null, ...(bk ? backupLines(bk) : []));
  const now = h('button', null, 'Back up now');
  now.addEventListener('click', async () => {
    now.disabled = true; now.textContent = 'Backing up…';
    try {
      const r = await api.backupNow();
      status = { ...status!, backup: r.status };
      lines.replaceChildren(...backupLines(r.status));
      msg.replaceChildren(notice('ok', `Saved ${r.backup.file}`));
    } catch (e) {
      status = await api.status().catch(() => status);
      if (status?.backup) lines.replaceChildren(...backupLines(status.backup));
      msg.replaceChildren(notice('error', errText(e)));
    } finally { now.disabled = false; now.textContent = 'Back up now'; }
  });
  return h('section.server-panel', null,
    h('h1', null, 'Server'),
    hl ? h('div', null, h('strong', null, 'Checker: '), hl.unwell ? h('span.bad', null, 'unwell (see above)') : 'working normally',
      hl.checkedAt ? h('span.muted', null, ` · looked ${ago(hl.checkedAt)}`) : null) : null,
    bk ? lines : null,
    bk ? h('div.actions', null, now) : null,
    msg);
}

// ---------- routing ----------

function handle(e: unknown) {
  if (e instanceof ApiError && (e.kind === 'unauthorized' || e.kind === 'not_configured')) { clearKey(); renderLogin(e.kind === 'unauthorized' ? 'The server rejected the saved key. Enter it again.' : undefined); return; }
  shell(notice('error', h('strong', null, 'Couldn’t reach pricewatch'), h('div', null, errText(e))), h('button', { onclick: () => void start() }, 'Try again'));
}

function show() {
  const r = route();
  clearTimeout(findTimer);
  const saleKey = /^sale\/([a-z-]+-\d{4})$/.exec(r)?.[1];
  if (saleKey) { void renderSaleReport(saleKey); return; }
  const findId = /^find\/(\d+)$/.exec(r)?.[1];
  if (findId) { void renderFind(Number(findId)); return; }
  if (r === 'find') {
    const gid = Number(new URLSearchParams(location.hash.split('?')[1] ?? '').get('group'));
    if (gid) { void renderFindStart(gid); return; }
  }
  if (r === 'add') renderAdd(new URLSearchParams(location.hash.split('?')[1] ?? '').get('url') ?? '');
  else if (r === 'alerts') void renderAlerts();
  else if (r === 'compare') renderCompare();
  else if (r === 'price-match') void renderPolicies();
  else if (r === 'settings') void renderSettings();
  else if (r === 'summary') void renderSummary(Number(new URLSearchParams(location.hash.split('?')[1] ?? '').get('days')) || 7);
  else { renderList(); if (openItemId) document.querySelector(`li.listing[data-item="${openItemId}"]`)?.scrollIntoView({ block: 'center' }); }
}

async function start() {
  if (!getKey()) { renderLogin(); return; }
  app.replaceChildren(h('p.muted.loading', null, 'Loading…'));
  try {
    await load();
    if (!status) status = await api.status();
    version = status.version;
    defaultThreshold = status.config?.defaultDropThreshold ?? 10;
    show();
  } catch (e) { handle(e); }
}

window.addEventListener('hashchange', () => { if (getKey()) show(); });
void start();
