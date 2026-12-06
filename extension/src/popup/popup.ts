import '../lib/base.css';
import './popup.css';
import { api, ApiError } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import { ago, money, STATUS_LABEL, STOCK_LABEL } from '../lib/format.ts';
import { readTab, type PageProduct } from '../lib/page.ts';
import { getSettings } from '../lib/settings.ts';
import { serverBuild, serverNotices } from '../lib/updates.ts';
import { sparkline } from '../lib/sparkline.ts';
import { autoFindField, unitLine, memberLine, deliveryLine, homeStoreLine, purchaseBlock, purchaseLine, sellerLine, conflictLine, flagBadge, flagBlock, flagSummary, seasonLine, browseBadge, clickable, hintBlock, hintSummary, problemLine, productImg, stockBadge, targetBadge, targetInput, whenText } from '../lib/bits.ts';
import { allowStores, browseUpdatesOn, canRead, observeTab } from '../lib/browsing.ts';
import { browseOnlyStore, domainOf, sameListing } from '../../../shared/src/urls.ts';
import type { Group, Item, Suggestion } from '../lib/types.ts';

const SPARK_DAYS = 60;

const app = document.getElementById('app')!;
const params = new URLSearchParams(location.search);

let items: Item[] = [];
let groups: Group[] = [];
let openGroupId: number | null = null;
let defaultThreshold = 10;
let openItemId: number | null = null;
let tab: chrome.tabs.Tab | undefined;
/** The dashboard's address, for links to it (set on load). */
let serverUrl: string | null = null;
/** The server's FIND_EVERY_DAYS (0 = automatic searches off). */
let findEveryDays: number | undefined;

const countEl = h('span.count');
const trackBox = h('div.track');
const banner = h('div', { role: 'status', 'aria-live': 'polite' });
/** Server-wide notices: pricewatch unwell, backup failed, this extension out of date. */
const notices = h('div.server-notices');
const list = h('ul.items', { 'aria-label': 'Tracked products' });

app.append(
  h('header', null,
    h('img', { src: 'icons/32.png', alt: '' }),
    h('h1', null, 'pricewatch', countEl),
    h('button.icon', { title: 'Refresh', 'aria-label': 'Refresh', onclick: () => void load() }, '↻'),
    h('button.icon', { title: 'Options', 'aria-label': 'Options', onclick: () => chrome.runtime.openOptionsPage() }, '⚙'),
  ),
  trackBox,
  h('div.scroll', null, h('div', { style: 'padding: 0 10px' }, notices, banner), list),
);


function showError(e: unknown) {
  const err = e instanceof ApiError ? e : new ApiError('http', String((e as Error)?.message ?? e));
  const actions: HTMLElement[] = [];
  if (['not_configured', 'no_permission', 'unauthorized'].includes(err.kind)) actions.push(h('button', { onclick: () => chrome.runtime.openOptionsPage() }, 'Open options'));
  if (err.kind === 'unreachable' || err.kind === 'http') actions.push(h('button', { onclick: () => void load() }, 'Try again'));
  const title = { not_configured: 'Not set up yet', no_permission: 'Needs permission', unreachable: 'Server unreachable', unauthorized: 'Wrong API key', exists: '', http: 'Server error' }[err.kind];
  banner.replaceChildren(h('div', { class: 'notice error', dataset: { error: err.kind } }, h('strong', null, title), h('div', null, err.message), actions.length ? h('div.actions', null, ...actions) : null));
}

/** Tell the background worker the tracked pages changed. */
const refreshWatch = () => void chrome.runtime.sendMessage({ type: 'watch-refresh' }).catch(() => {});

/**
 * "Let pricewatch read <store> pages": asked from a click (Brave needs one).
 * Brave may close the popup while it asks; the answer is kept either way.
 */
function allowButton(domain: string, store: string, after?: () => void) {
  return h('button', { class: 'allow-store', onclick: () => {
    void allowStores([domain]).then((ok) => { if (ok) { refreshWatch(); after?.(); } });
  } }, `Allow reading ${store} pages`);
}

/** Opening the popup on a tracked page is a visit too (the toolbar click lets it read the page). */
let observedHere = false;
async function observeHere(it: Item) {
  if (observedHere || !tab?.id) return;
  observedHere = true;
  if (!(await browseUpdatesOn())) return;
  const r = await observeTab(tab.id, { id: it.id, url: it.url, domain: it.domain, browseOnly: it.browseOnly, lastSeenAt: it.lastSeenAt }).catch(() => null);
  if (r?.outcome === 'recorded') await load();
}

async function load() {
  try {
    const [list_, groups_, status, build, settings] = await Promise.all([api.items(SPARK_DAYS), api.groups(), api.status().catch(() => null), serverBuild(), getSettings()]);
    items = list_;
    groups = groups_;
    if (status?.config) defaultThreshold = status.config.defaultDropThreshold ?? 10;
    serverUrl = settings.serverUrl;
    findEveryDays = status?.config?.findEveryDays;
    notices.replaceChildren(...serverNotices(status, build, settings.serverUrl, (hash) => void chrome.tabs.create({ url: settings.serverUrl + '/' + hash })));
    banner.replaceChildren();
    renderList();
    renderTrack();
  } catch (e) {
    showError(e);
    list.replaceChildren();
    renderTrack(true);
  }
}

// ---------- Track this page ----------

function renderTrack(serverDown = false) {
  const tracked = tab?.url ? items.find((i) => sameListing(i.url, tab!.url!)) : undefined;
  if (tracked) {
    const note = h('div.tracked-note', null, h('span', { class: 'badge in_stock' }, '✓ Tracked'),
      h('span.muted', null, 'You’re tracking this page.'),
      h('a', { href: '#', onclick: (e: Event) => { e.preventDefault(); openItemId = tracked.id; renderList(); document.querySelector(`[data-item="${tracked.id}"]`)?.scrollIntoView({ block: 'nearest' }); } }, 'Show'));
    const allow = h('div.allow');
    trackBox.replaceChildren(note, allow);
    void canRead(tracked.domain).then((yes) => {
      if (!yes) allow.replaceChildren(h('div.hint', null, `Update its price whenever you open this page?`), allowButton(tracked.domain, tracked.store, () => allow.replaceChildren()));
    });
    void observeHere(tracked);
    return;
  }
  const btn = h('button', { class: 'primary', id: 'track', disabled: serverDown || !tab?.id }, 'Track this page');
  btn.addEventListener('click', () => void startTrack());
  trackBox.replaceChildren(btn);
}

async function startTrack() {
  if (!tab?.id) return;
  trackBox.replaceChildren(h('div.muted', null, 'Reading this page…'));
  const r = await readTab(tab.id);
  if (!r.ok) return trackProblem(r);
  const p = r.product!;
  const suggestions = await api.suggest({ title: p.title ?? '', gtin: p.gtin ?? null, mpn: p.mpn ?? null, url: r.url ?? null }).catch(() => [] as Suggestion[]);
  renderConfirm(r, suggestions);
}

function trackProblem(r: PageProduct) {
  const msg = {
    not_product: ['Not a product page', 'pricewatch couldn’t find a product on this page. Open the product’s own page (not a search or category page) and try again.'],
    price_not_found: ['Price not found', `Found “${r.product?.title ?? 'a product'}”, but no price on the page. If the price only appears after picking an option, choose one first. Otherwise this site may need its own extractor.`],
    cant_read: ['Can’t read this page', r.message ?? ''],
  }[r.error ?? 'cant_read']!;
  trackBox.replaceChildren(h('div', { class: 'notice warn', dataset: { error: r.error ?? 'cant_read' } }, h('strong', null, msg[0]), h('div', null, msg[1]),
    h('div.actions', null, h('button', { onclick: () => renderTrack() }, 'OK'))));
}

const REASON: Record<Suggestion['reason'], string> = { gtin: 'same barcode', mpn: 'same model number', title: 'similar name' };

/** "Same product as…" choices. Barcode/model matches are preselected; name-only matches must be picked. */
function groupChoice(suggestions: Suggestion[]) {
  const name = `group-${Math.random().toString(36).slice(2)}`;
  const strong = suggestions[0] && suggestions[0].reason !== 'title' && !suggestions[0].conflict ? suggestions[0].groupId : null;
  const radio = (value: string, checked: boolean, ...label: (Node | string | null)[]) =>
    h('label.choice', null, h('input', { type: 'radio', name, value, checked }), h('span', null, ...label));
  const box = h('fieldset.group-choice', null,
    h('legend', null, 'Same product as one you track?'),
    ...suggestions.map((sg) => {
      const cheapest = sg.group.items.find((i) => i.id === sg.group.cheapestItemId);
      return radio(String(sg.groupId), sg.groupId === strong,
        h('strong', null, sg.group.name), h('br'),
        h('span.muted', null, `${sg.group.items.map((i) => i.store).join(', ')}${cheapest?.priceCents != null ? ` · ${money(cheapest.priceCents)}` : ''} · ${REASON[sg.reason]}`),
        conflictLine(sg.conflict));
    }),
    radio('', strong === null, 'No, a new product'),
  );
  return { el: suggestions.length ? box : null, value: () => Number((box.querySelector('input:checked') as HTMLInputElement | null)?.value) || undefined };
}

function renderConfirm(r: PageProduct, suggestions: Suggestion[] = []) {
  const choice = groupChoice(suggestions);
  const p = r.product!;
  const title = h('input', { type: 'text', value: p.title ?? '', 'aria-label': 'Name', required: true });
  const anyDrop = h('input', { type: 'checkbox', checked: true });
  const threshold = h('input', { type: 'number', min: '1', max: '90', step: '1', value: String(defaultThreshold), 'aria-label': 'Big drop threshold (%)' });
  const backInStock = h('input', { type: 'checkbox', checked: true });
  const target = targetInput(null);
  const host = r.url ? new URL(r.url).hostname : '';
  const blocked = browseOnlyStore(host);
  const browseOnly = h('input', { type: 'checkbox', checked: !!blocked, id: 'browse-only' });
  const err = h('div');
  const go = h('button', { class: 'primary', type: 'submit' }, 'Track it');
  // Keep Shopify-style variant URLs; otherwise the page's canonical URL.
  const url = r.url && /[?&]variant=/.test(r.url) ? r.url : p.canonicalUrl ?? r.url!;

  const form = h('form.confirm', { onsubmit: async (e: Event) => {
    e.preventDefault();
    go.disabled = true; go.textContent = 'Adding…';
    try {
      const pct = Number(threshold.value);
      await api.addItem({
        url, title: title.value.trim(), readTitle: p.title ?? undefined, store: r.store, priceCents: p.priceCents ?? null, memberPriceCents: p.memberPriceCents ?? null, wasPriceCents: p.wasPriceCents ?? null, stock: p.stock,
        currency: p.currency, imageUrl: p.imageUrl ?? null, gtin: p.gtin ?? null, mpn: p.mpn ?? null, sku: p.sku ?? null, brand: p.brand ?? null,
        settings: { alertAnyDrop: anyDrop.checked, dropThresholdPct: pct === defaultThreshold ? null : pct, alertBackInStock: backInStock.checked, targetPriceCents: target.value() },
        groupId: choice.value(), browseOnly: browseOnly.checked,
      });
      await load();
      refreshWatch();
      const domain = domainOf(host);
      const allowed = await canRead(domain);
      trackBox.replaceChildren(h('div', { class: 'notice ok', id: 'tracking' },
        browseOnly.checked ? 'Tracking. Its price updates whenever you open this page.' : 'Tracking. The server will check it within a minute.',
        allowed ? null : h('div.allow', null,
          h('div', null, browseOnly.checked ? `Brave needs your OK for pricewatch to read ${r.store ?? domain} pages, or it can’t update:` : `Also update it when you open the page?`),
          allowButton(domain, r.store ?? domain, () => trackBox.querySelector('.allow')?.remove()))));
      if (!browseOnly.checked) setTimeout(() => void load(), 25_000);
    } catch (e) {
      go.disabled = false; go.textContent = 'Track it';
      if (e instanceof ApiError && e.kind === 'exists') { trackBox.replaceChildren(h('div', { class: 'notice warn' }, 'You’re already tracking this page.')); await load(); return; }
      err.replaceChildren(h('div', { class: 'notice error' }, e instanceof ApiError ? e.message : String(e)));
    }
  } },
    productImg(p.imageUrl),
    h('div.facts', null,
      h('div', null, h('span.price', null, money(p.priceCents, p.currency)), ' ', p.wasPriceCents ? h('s.was', null, money(p.wasPriceCents)) : null),
      h('div', null, h('span', { class: `badge ${p.stock}` }, STOCK_LABEL[p.stock]), ' ', h('span.muted', null, r.store ?? '')),
    ),
    h('div.full', null, title),
    h('div.full.url', null, url),
    h('div.full.settings', null,
      h('label', null, anyDrop, 'Alert on any price drop'), h('span'),
      h('label', null, 'Big-drop alert (high priority) at'), h('label', null, threshold, '%'),
      h('label', null, backInStock, 'Alert when back in stock'), h('span'),
      h('label', null, 'Alert at or below (target)'), h('label', null, '$', target.el),
      h('label.wide', null, browseOnly, 'Only update when I visit (no server checks)'),
    ),
    blocked ? h('div.full.hint.browse-note', null, `${blocked.store} blocks pricewatch’s server, so its price can only update when you open this page in Brave.`) : null,
    choice.el ? h('div.full', null, choice.el) : null,
    h('div.full', null, err),
    h('div.full.buttons', null, h('button', { type: 'button', onclick: () => renderTrack() }, 'Cancel'), go),
  );
  trackBox.replaceChildren(form);
  title.focus();
}

// ---------- Item list ----------

function renderList() {
  countEl.textContent = items.length ? `· ${items.length}` : '';
  if (!items.length) {
    list.replaceChildren(h('li.empty', null, 'Nothing tracked yet. Open a product page and press “Track this page”.'));
    return;
  }
  // Groups come from the server; items (with sparklines) are attached by groupId.
  const byGroup = new Map<number, Item[]>();
  for (const it of items) byGroup.set(it.groupId, [...(byGroup.get(it.groupId) ?? []), it]);
  const known = new Set(groups.map((g) => g.id));
  const orphan = items.filter((i) => !known.has(i.groupId)); // only if the two requests raced
  list.replaceChildren(
    ...groups.filter((g) => byGroup.has(g.id)).map((g) => {
      const its = byGroup.get(g.id)!;
      return its.length === 1 ? itemEl(its[0]!) : groupEl(g, its);
    }),
    ...orphan.map(itemEl),
  );
}

const cheapestOf = (g: Group, its: Item[]) => its.find((i) => i.id === g.cheapestItemId);

function sparkBtn(label: string, it: Item, groupId: number) {
  return h('button.spark-btn', { title: 'Price history', 'aria-label': `Price history for ${label}`, onclick: (e: Event) => { e.stopPropagation(); openHistory(groupId, it.id); } },
    sparkline(it.spark ?? [], { days: SPARK_DAYS }));
}

function itemEl(it: Item): HTMLLIElement {
  const open = openItemId === it.id;
  const row = h('div.item-row', clickable(open, () => toggle(it.id)),
    productImg(it.imageUrl),
    h('div', null,
      h('div.title', null, it.title),
      h('div.meta', null,
        h('span.price', null, it.priceCents !== null ? money(it.priceCents, it.currency) : 'Checking…'),
        it.wasPriceCents ? h('s.was', null, money(it.wasPriceCents)) : null,
        stockBadge(it),
        targetBadge(it),
        browseBadge(it),
        h('span.store', null, it.store),
      ),
      sellerLine(it),
      memberLine(it),
      unitLine(it),
      homeStoreLine(it),
      deliveryLine(it),
      purchaseLine(it),
      problemLine(it),
    ),
    sparkBtn(it.title, it, it.groupId),
  );
  return h('li.item', { dataset: { item: String(it.id), group: String(it.groupId) } }, row, open ? details(it, 1) : null);
}

/** A product sold by several stores: one card, the cheapest store highlighted. */
function groupEl(g: Group, its: Item[]): HTMLLIElement {
  const cheapest = cheapestOf(g, its);
  const open = openGroupId === g.id;
  const image = its.find((i) => i.imageUrl)?.imageUrl;
  const head = h('div.item-row.group-head', clickable(open, () => { openGroupId = open ? null : g.id; renderList(); }),
    productImg(image),
    h('div', null,
      h('div.title', null, g.name),
      h('div.meta', null,
        cheapest?.priceCents != null ? h('span', null, 'from ', h('span.price', null, money(cheapest.priceCents, cheapest.currency)), ` at ${cheapest.store}`) : h('span.price', null, 'Checking…'),
        h('span.store', null, `· ${its.length} stores`),
      ),
      flagSummary(g),
      hintSummary(g),
    ),
    cheapest ? sparkBtn(g.name, cheapest, g.id) : h('span'),
  );
  // Cheapest first, then by price; unpriced last.
  const sorted = [...its].sort((a, b) => (a.id === g.cheapestItemId ? -1 : b.id === g.cheapestItemId ? 1 : (a.priceCents ?? Infinity) - (b.priceCents ?? Infinity)));
  const stores = h('ul.stores', { 'aria-label': `Stores for ${g.name}` }, ...sorted.map((it) => {
    const isCheapest = it.id === g.cheapestItemId;
    const sopen = openItemId === it.id;
    return h('li', { class: isCheapest ? 'store-row cheapest' : 'store-row', dataset: { item: String(it.id) } },
      h('div.store-line', clickable(sopen, () => toggle(it.id)),
        h('span.store-name', null, it.store),
        h('span.price', null, it.priceCents !== null ? money(it.priceCents, it.currency) : it.lastCheckedAt ? '–' : 'Checking…'),
        it.wasPriceCents ? h('s.was', null, money(it.wasPriceCents)) : null,
        stockBadge(it),
        targetBadge(it),
        browseBadge(it),
        flagBadge(it),
        isCheapest ? h('span.badge.cheapest-badge', null, 'Cheapest') : null,
        sellerLine(it),
        purchaseLine(it),
        problemLine(it),
      ),
      sopen ? details(it, its.length, g) : null);
  }));
  return h('li.item.group', { dataset: { group: String(g.id) } }, head, open ? groupDetails(g) : null, stores);
}

/** Product-level actions: rename, merge another product into this one, history. */
function groupDetails(g: Group): HTMLElement {
  const msg = h('div', { role: 'status', 'aria-live': 'polite' });
  const name = h('input', { type: 'text', value: g.name, 'aria-label': 'Product name' });
  name.addEventListener('change', async () => {
    const v = name.value.trim(); if (!v || v === g.name) return;
    try { await api.renameGroup(g.id, v); await load(); } catch (e) { msg.replaceChildren(h('div', { class: 'notice error' }, (e as Error).message)); }
  });
  const merge = productPicker(g.id, 'Merge with another product…', async (otherId) => {
    try { await api.mergeGroups(g.id, otherId); openGroupId = g.id; await load(); } catch (e) { msg.replaceChildren(h('div', { class: 'notice error' }, (e as Error).message)); }
  });
  return h('div.details.group-details', null,
    h('label.full-label', null, 'Name', name),
    h('div.actions', null, merge, h('button', { onclick: () => openHistory(g.id) }, 'History'), findBtn(g.id)),
    autoFindField(g, findEveryDays, async (on) => {
      try { await api.setAutoFind(g.id, on); await load(); } catch (e) { msg.replaceChildren(h('div', { class: 'notice error' }, (e as Error).message)); }
    }),
    msg);
}

/** A <select> of the other products; calls back with the chosen group id. */
function productPicker(excludeGroupId: number, placeholder: string, onPick: (groupId: number) => void) {
  const others = groups.filter((x) => x.id !== excludeGroupId && x.items.length);
  if (!others.length) return null;
  const sel = h('select', { 'aria-label': placeholder },
    h('option', { value: '' }, placeholder),
    ...others.map((x) => h('option', { value: String(x.id) }, `${x.name} (${x.items.map((i) => i.store).join(', ')})`)));
  sel.addEventListener('change', () => { const v = Number(sel.value); if (v) onPick(v); });
  return sel;
}

function toggle(id: number) { openItemId = openItemId === id ? null : id; renderList(); }

/**
 * "Find at other stores" runs on the server for a few minutes, so it lives on
 * the web dashboard: this opens it there (signed in once per browser).
 */
function findBtn(groupId: number) {
  const g = groups.find((x) => x.id === groupId);
  const f = g?.lastFind;
  const path = f && (f.status === 'queued' || f.status === 'running' || f.found) ? `/#/find/${f.id}` : `/#/find?group=${groupId}`;
  const label = f && (f.status === 'queued' || f.status === 'running') ? 'Searching other stores…' : f?.found ? `Found elsewhere (${f.found})` : 'Find at other stores';
  return h('button', { title: 'Opens the pricewatch dashboard', onclick: async () => {
    const { serverUrl } = await getSettings();
    void chrome.tabs.create({ url: serverUrl + path });
  } }, label);
}

function openHistory(groupId: number, itemId?: number) {
  void chrome.tabs.create({ url: chrome.runtime.getURL(`history.html?group=${groupId}${itemId ? `&item=${itemId}` : ''}`) });
}

/** Listing settings and actions. `groupSize` > 1: it shares a product with other stores. */
function details(it: Item, groupSize: number, g?: Group): HTMLElement {
  const msg = h('div', { role: 'status', 'aria-live': 'polite' });
  const save = async (body: object) => {
    try { const u = await api.updateItem(it.id, body); items = items.map((x) => (x.id === u.id ? { ...u, spark: x.spark, stats: x.stats } : x)); }
    catch (e) { msg.replaceChildren(h('div', { class: 'notice error' }, (e as Error).message)); }
  };
  const anyDrop = h('input', { type: 'checkbox', checked: it.settings.alertAnyDrop, onchange: () => void save({ settings: { alertAnyDrop: anyDrop.checked } }) });
  const threshold = h('input', { type: 'number', min: '1', max: '90', step: '1', value: String(it.settings.dropThresholdPct), 'aria-label': 'Big drop threshold (%)' });
  threshold.addEventListener('change', () => {
    const v = Math.round(Number(threshold.value));
    if (!(v >= 1 && v <= 90)) { threshold.value = String(it.settings.dropThresholdPct); return; }
    void save({ settings: { dropThresholdPct: v } });
  });
  const back = h('input', { type: 'checkbox', checked: it.settings.alertBackInStock, onchange: () => void save({ settings: { alertBackInStock: back.checked } }) });
  const target = targetInput(it.settings.targetPriceCents, (c) => void save({ settings: { targetPriceCents: c } }).then(renderList));

  const browseOnly = h('input', { type: 'checkbox', checked: it.browseOnly, onchange: () => void save({ browseOnly: browseOnly.checked }).then(() => { refreshWatch(); renderList(); }) });
  const allow = h('div.allow');
  void canRead(it.domain).then((yes) => {
    if (!yes) allow.replaceChildren(h('span.hint', null, it.browseOnly ? 'Brave hasn’t allowed pricewatch to read this store’s pages, so it can’t update. ' : ''), allowButton(it.domain, it.store, () => allow.replaceChildren()));
  });
  const checkBtn = h('button', { hidden: it.browseOnly }, 'Check now');
  checkBtn.addEventListener('click', async () => {
    checkBtn.disabled = true; checkBtn.textContent = 'Checking…';
    msg.replaceChildren();
    try {
      const r = await api.checkNow(it.id);
      const st = r.check?.status ?? 'error';
      msg.replaceChildren(h('div', { class: `notice ${st === 'ok' ? 'ok' : 'error'}` }, st === 'ok' ? `Checked: ${money(r.item.priceCents)} · ${STOCK_LABEL[r.item.stock]}` : `${STATUS_LABEL[st] ?? st}${r.check?.error ? `: ${r.check.error}` : ''}`));
      const fresh = await api.items(SPARK_DAYS); items = fresh;
      setTimeout(renderList, 1500);
    } catch (e) { msg.replaceChildren(h('div', { class: 'notice error' }, (e as Error).message)); }
    finally { checkBtn.disabled = false; checkBtn.textContent = 'Check now'; }
  });

  const del = h('button.danger', null, 'Delete');
  del.addEventListener('click', async () => {
    if (del.dataset.armed !== '1') { del.dataset.armed = '1'; del.textContent = 'Really delete?'; return; }
    try { await api.deleteItem(it.id); items = items.filter((x) => x.id !== it.id); openItemId = null; renderList(); renderTrack(); refreshWatch(); }
    catch (e) { msg.replaceChildren(h('div', { class: 'notice error' }, (e as Error).message)); }
  });

  const fail = (e: unknown) => msg.replaceChildren(h('div', { class: 'notice error' }, (e as Error).message));
  const move = productPicker(it.groupId, groupSize > 1 ? 'Move to another product…' : 'Same product as…', async (gid) => {
    try { await api.updateItem(it.id, { groupId: gid }); openItemId = null; openGroupId = null; await load(); } catch (e) { fail(e); }
  });
  const separate = groupSize > 1 ? h('button', { title: 'Make this listing its own product', onclick: async () => {
    try { await api.splitItem(it.id); openItemId = it.id; await load(); } catch (e) { fail(e); }
  } }, 'Separate') : null;

  const flag = flagBlock(it, groupSize, {
    separate: async () => { try { await api.splitItem(it.id); openItemId = it.id; await load(); } catch (e) { fail(e); } },
    same: async () => { try { await api.setIdentityOk(it.id, true); await load(); } catch (e) { fail(e); } },
  });

  const bought = purchaseBlock(it, {
    buy: async (b) => { await api.addPurchase(it.id, b); await load(); },
    remove: async (id) => { try { await api.deletePurchase(id); await load(); } catch (e) { fail(e); } },
    pause: async () => { try { await api.updateItem(it.id, { paused: true }); await load(); } catch (e) { fail(e); } },
  });

  return h('div.details', null,
    flag,
    bought,
    h('div.settings', null,
      h('label', null, anyDrop, 'Alert on any price drop'), h('span'),
      h('label', null, 'Big-drop alert (high priority) at'), h('label', null, threshold, '%'),
      h('label', null, back, 'Alert when back in stock'), h('span'),
      h('label', null, 'Alert at or below (target)'), h('label', null, '$', target.el),
      h('label.wide', null, browseOnly, 'Only update when I visit (no server checks)'),
    ),
    it.stats?.summary ? h('div.stats', null, it.stats.note ? h('strong', null, `${it.stats.note}. `) : null, it.stats.summary) : null,
    seasonLine(it.stats),
    g ? hintBlock(it, g, serverUrl ? `${serverUrl}/#/price-match` : null) : null,
    h('div.when', null, whenText(it)),
    allow,
    h('div.actions', null,
      checkBtn,
      h('button', { onclick: () => openHistory(it.groupId, it.id) }, 'History'),
      h('button', { onclick: () => void chrome.tabs.create({ url: it.url }) }, 'Open page'),
      groupSize === 1 ? findBtn(it.groupId) : null,
      h('span.spacer'),
      del,
    ),
    move || separate ? h('div.actions.grouping', null, move, separate) : null,
    msg,
  );
}

// ---------- start ----------

async function findTab(): Promise<chrome.tabs.Tab | undefined> {
  // ?tab=<id> lets tests (and an "open in tab" popup) point at a specific tab.
  const id = Number(params.get('tab'));
  if (id) return chrome.tabs.get(id).catch(() => undefined);
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t;
}

tab = await findTab();
renderTrack(true);
await load();
