// pricewatch web dashboard: everything the popup does, from any browser on the
// tailnet or LAN (phone included), plus adding a product by pasting its URL.
import { ApiError, clearKey, getKey, setKey } from './source.ts';
import '../../extension/src/lib/base.css';
import './web.css';
import { api, call } from '../../extension/src/lib/api.ts';
import { h } from '../../extension/src/lib/dom.ts';
import { ago, money, STATUS_LABEL, STOCK_LABEL } from '../../extension/src/lib/format.ts';
import { sparkline } from '../../extension/src/lib/sparkline.ts';
import { clickable, problemLine, productImg, stockBadge, targetBadge, targetInput } from '../../extension/src/lib/bits.ts';
import type { ExtractResponse, Group, Item, Suggestion } from '../../extension/src/lib/types.ts';

const SPARK_DAYS = 60;
const app = document.getElementById('app')!;

let items: Item[] = [];
let groups: Group[] = [];
let openItemId: number | null = null;
let openGroupId: number | null = null;
let filter = '';
let defaultThreshold = 10;
let version = '';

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
      h('nav.tabs', { 'aria-label': 'Sections' }, tab('list', `Products${items.length ? ` (${new Set(items.map((i) => i.groupId)).size})` : ''}`), tab('compare', 'Compare'), tab('add', 'Add'), tab('alerts', 'Alerts')),
      h('button.link.signout', { onclick: () => { clearKey(); void start(); } }, 'Sign out'),
    ),
    ...content.filter((c): c is Node => c !== null),
    h('footer.foot', null, version ? `pricewatch ${version}` : ''),
  );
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
  [items, groups] = await Promise.all([api.items(SPARK_DAYS), api.groups()]);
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
  shell(h('div.toolbar', null, search, h('button', { onclick: () => void refresh() }, 'Refresh')), list);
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
          h('button.link.edit-product', { 'aria-expanded': String(openGroupId === g.id), onclick: () => { openGroupId = openGroupId === g.id ? null : g.id; renderList(); } }, openGroupId === g.id ? 'Close' : 'Edit product')),
      ),
      h('a.spark-link', { href: historyHref(g.id, cheapest.id), title: 'Price history', 'aria-label': `Price history for ${g.name}` }, sparkline(cheapest.spark ?? [], { days: SPARK_DAYS, width: 120, height: 34 })),
    ),
    openGroupId === g.id ? groupPanel(g) : null,
    h('ul.listings', { 'aria-label': `Stores for ${g.name}` }, ...sorted.map((it) => listing(it, g, its.length, its.length > 1 && it.id === g.cheapestItemId))),
  );
}

function listing(it: Item, g: Group, groupSize: number, isCheapest: boolean) {
  const open = openItemId === it.id;
  return h('li.listing', { dataset: { item: String(it.id) }, class: open ? 'open' : '' },
    h('div.listing-row', clickable(open, () => { openItemId = open ? null : it.id; renderList(); }),
      h('span.store', null, it.store),
      h('span.price', null, it.priceCents !== null ? money(it.priceCents, it.currency) : it.lastCheckedAt ? '–' : 'Checking…'),
      it.wasPriceCents ? h('s.was', null, money(it.wasPriceCents)) : null,
      stockBadge(it), targetBadge(it),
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

  const checkBtn = h('button', null, 'Check now');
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
  const pause = h('button', { onclick: () => void save({ paused: !it.paused }, true) }, it.paused ? 'Resume checks' : 'Pause checks');
  const del = h('button.danger', null, 'Delete');
  del.addEventListener('click', async () => {
    if (del.dataset.armed !== '1') { del.dataset.armed = '1'; del.textContent = 'Really delete?'; return; }
    try { await api.deleteItem(it.id); openItemId = null; await load(); renderList(); } catch (e) { fail(e); }
  });

  return h('div.details', null,
    h('div.settings', null,
      h('label', null, anyDrop, 'Alert on any price drop'), h('span'),
      h('label', null, 'Big-drop alert (high priority) at'), h('label', null, threshold, '%'),
      h('label', null, back, 'Alert when back in stock'), h('span'),
      h('label', null, 'Alert at or below (target)'), h('label', null, '$', target.el),
    ),
    it.stats?.summary ? h('div.stats', null, it.stats.note ? h('strong', null, `${it.stats.note}. `) : null, it.stats.summary) : null,
    h('div.when', null, `${it.title} · checked ${ago(it.lastCheckedAt)}${it.lastError ? ` (${it.lastError})` : ''}${it.paused ? ' · paused' : ` · next check ${new Date(it.nextCheckAt).toLocaleString('en-AU', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`}`),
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
    const hint = r.status === 'blocked' ? 'This store refuses the server’s browser, so it can’t be tracked.'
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
  const strong = suggestions.find((s) => s.reason !== 'title') ? suggestions[0]!.groupId : null;
  const radio = (value: string, checked: boolean, ...label: (Node | string)[]) =>
    h('label.choice', null, h('input', { type: 'radio', name: 'group', value, checked }), h('span', null, ...label));
  const choice = suggestions.length ? h('fieldset.choices', null, h('legend', null, 'Same product as one you track?'),
    ...suggestions.map((sg) => radio(String(sg.groupId), sg.groupId === strong, h('strong', null, sg.group.name), h('br'), h('span.muted', null, `${sg.group.items.map((i) => i.store).join(', ')} · ${REASON[sg.reason]}`))),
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
        url, title: title.value.trim(), store: r.store ?? undefined, priceCents: p.priceCents ?? null, wasPriceCents: p.wasPriceCents ?? null, stock: p.stock,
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
  const saved = new Set((localStorage.getItem(COMPARE_KEY) ?? '').split(',').map(Number).filter((id) => live.some((g) => g.id === id)));
  const lines = () => live.filter((g) => saved.has(g.id)).reduce((n, g) => n + g.items.length, 0);
  const go = h('a.button.primary', { href: '#' }, '');
  const count = h('span.muted');
  const boxes: { g: Group; box: HTMLInputElement }[] = [];
  const sync = () => {
    localStorage.setItem(COMPARE_KEY, [...saved].join(','));
    const n = lines();
    for (const { g, box } of boxes) box.disabled = !box.checked && n + g.items.length > MAX_LINES;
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
      h('span.compare-name', null, h('strong', null, g.name), h('br'), h('span.muted', null, `${g.items.map((i) => i.store).join(', ')}${g.items.length > 1 ? ` · ${g.items.length} lines` : ''}`)),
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

// ---------- alerts ----------

async function renderAlerts() {
  shell(h('p.muted', null, 'Loading…'));
  try {
    const alerts = await api.alerts(100);
    const ICON: Record<string, string> = { drop: '📉', big_drop: '💸', target: '🎯', back_in_stock: '📦', broken: '⚠️', test: '🔔' };
    shell(h('section.alerts', null,
      h('div.toolbar', null, h('h1', null, 'Recent alerts'), h('span.spacer'),
        h('button', { onclick: async (e: Event) => {
          const b = e.currentTarget as HTMLButtonElement; b.disabled = true;
          try { await api.testAlert(); b.textContent = 'Sent'; void renderAlerts(); } catch (x) { b.textContent = errText(x); }
        } }, 'Send a test alert')),
      alerts.length ? h('ul.alert-list', null, ...alerts.map((a) => h('li', { class: a.priority === 'high' ? 'high' : '' },
        h('div.alert-title', null, `${ICON[a.kind] ?? '•'} `, a.url ? h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer' }, a.title) : a.title),
        h('div.alert-msg', null, a.message),
        h('div.muted', null, `${new Date(a.sentAt).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })}${a.delivered ? '' : ` · not delivered yet${a.error ? ` (${a.error})` : ''}`}`))))
        : h('p.muted', null, 'No alerts yet.')));
  } catch (e) { handle(e); }
}

// ---------- routing ----------

function handle(e: unknown) {
  if (e instanceof ApiError && (e.kind === 'unauthorized' || e.kind === 'not_configured')) { clearKey(); renderLogin(e.kind === 'unauthorized' ? 'The server rejected the saved key. Enter it again.' : undefined); return; }
  shell(notice('error', h('strong', null, 'Couldn’t reach pricewatch'), h('div', null, errText(e))), h('button', { onclick: () => void start() }, 'Try again'));
}

function show() {
  const r = route();
  if (r === 'add') renderAdd(new URLSearchParams(location.hash.split('?')[1] ?? '').get('url') ?? '');
  else if (r === 'alerts') void renderAlerts();
  else if (r === 'compare') renderCompare();
  else { renderList(); if (openItemId) document.querySelector(`li.listing[data-item="${openItemId}"]`)?.scrollIntoView({ block: 'center' }); }
}

async function start() {
  if (!getKey()) { renderLogin(); return; }
  app.replaceChildren(h('p.muted.loading', null, 'Loading…'));
  try {
    const [st] = await Promise.all([
      call<{ version: string; config?: { defaultDropThreshold?: number } }>('GET', '/api/status'),
      load(),
    ]);
    version = st.version;
    defaultThreshold = st.config?.defaultDropThreshold ?? 10;
    show();
  } catch (e) { handle(e); }
}

window.addEventListener('hashchange', () => { if (getKey()) show(); });
void start();
