import '../lib/base.css';
import './popup.css';
import { api, ApiError } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import { ago, money, STATUS_LABEL, STOCK_LABEL } from '../lib/format.ts';
import { readTab, type PageProduct } from '../lib/page.ts';
import { sparkline } from '../lib/sparkline.ts';
import type { Item } from '../lib/types.ts';

const SPARK_DAYS = 60;

/** Product image, or a plain placeholder if there's none or it fails to load. */
const productImg = (src: string | null | undefined) => {
  if (!src) return h('div.noimg', { 'aria-hidden': 'true' });
  const img = h('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => img.replaceWith(h('div.noimg', { 'aria-hidden': 'true' })), { once: true });
  return img;
};
const app = document.getElementById('app')!;
const params = new URLSearchParams(location.search);

let items: Item[] = [];
let defaultThreshold = 10;
let openItemId: number | null = null;
let tab: chrome.tabs.Tab | undefined;

const countEl = h('span.count');
const trackBox = h('div.track');
const banner = h('div', { role: 'status', 'aria-live': 'polite' });
const list = h('ul.items', { 'aria-label': 'Tracked items' });

app.append(
  h('header', null,
    h('img', { src: 'icons/32.png', alt: '' }),
    h('h1', null, 'pricewatch', countEl),
    h('button.icon', { title: 'Refresh', 'aria-label': 'Refresh', onclick: () => void load() }, '↻'),
    h('button.icon', { title: 'Options', 'aria-label': 'Options', onclick: () => chrome.runtime.openOptionsPage() }, '⚙'),
  ),
  trackBox,
  h('div.scroll', null, h('div', { style: 'padding: 0 10px' }, banner), list),
);

/** Same rule the server uses to identify a listing (enough to spot "already tracked"). */
const sameListing = (a: string, b: string) => {
  const norm = (u: string) => { try { const x = new URL(u); return x.host.replace(/^www\./, '') + x.pathname.replace(/\/$/, ''); } catch { return u; } };
  const asin = (u: string) => u.match(/amazon\.[^/]+\/.*?(?:dp|gp\/product)\/([A-Z0-9]{10})/)?.[1];
  return asin(a) && asin(a) === asin(b) ? true : norm(a) === norm(b);
};

function showError(e: unknown) {
  const err = e instanceof ApiError ? e : new ApiError('http', String((e as Error)?.message ?? e));
  const actions: HTMLElement[] = [];
  if (['not_configured', 'no_permission', 'unauthorized'].includes(err.kind)) actions.push(h('button', { onclick: () => chrome.runtime.openOptionsPage() }, 'Open options'));
  if (err.kind === 'unreachable' || err.kind === 'http') actions.push(h('button', { onclick: () => void load() }, 'Try again'));
  const title = { not_configured: 'Not set up yet', no_permission: 'Needs permission', unreachable: 'Server unreachable', unauthorized: 'Wrong API key', exists: '', http: 'Server error' }[err.kind];
  banner.replaceChildren(h('div', { class: 'notice error', dataset: { error: err.kind } }, h('strong', null, title), h('div', null, err.message), actions.length ? h('div.actions', null, ...actions) : null));
}

async function load() {
  try {
    const [list_, status] = await Promise.all([api.items(SPARK_DAYS), api.status().catch(() => null)]);
    items = list_;
    if (status && 'config' in (status as any)) defaultThreshold = (status as any).config.defaultDropThreshold ?? 10;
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
    trackBox.replaceChildren(h('div.tracked-note', null, h('span', { class: 'badge in_stock' }, '✓ Tracked'),
      h('span.muted', null, 'You’re tracking this page.'),
      h('a', { href: '#', onclick: (e: Event) => { e.preventDefault(); openItemId = tracked.id; renderList(); document.querySelector(`[data-item="${tracked.id}"]`)?.scrollIntoView({ block: 'nearest' }); } }, 'Show')));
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
  renderConfirm(r);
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

function renderConfirm(r: PageProduct) {
  const p = r.product!;
  const title = h('input', { type: 'text', value: p.title ?? '', 'aria-label': 'Name', required: true });
  const anyDrop = h('input', { type: 'checkbox', checked: true });
  const threshold = h('input', { type: 'number', min: '1', max: '90', step: '1', value: String(defaultThreshold), 'aria-label': 'Big drop threshold (%)' });
  const backInStock = h('input', { type: 'checkbox', checked: true });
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
        url, title: title.value.trim(), store: r.store, priceCents: p.priceCents ?? null, wasPriceCents: p.wasPriceCents ?? null, stock: p.stock,
        currency: p.currency, imageUrl: p.imageUrl ?? null, gtin: p.gtin ?? null, mpn: p.mpn ?? null, sku: p.sku ?? null, brand: p.brand ?? null,
        settings: { alertAnyDrop: anyDrop.checked, dropThresholdPct: pct === defaultThreshold ? null : pct, alertBackInStock: backInStock.checked },
      });
      await load();
      trackBox.replaceChildren(h('div', { class: 'notice ok' }, 'Tracking. The server will check it within a minute.'));
      setTimeout(() => void load(), 25_000);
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
    ),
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
  list.replaceChildren(...items.map(itemEl));
}

function itemEl(it: Item): HTMLLIElement {
  const failing = it.lastStatus && it.lastStatus !== 'ok';
  const open = openItemId === it.id;
  const spark = h('button.spark-btn', { title: 'Price history', 'aria-label': `Price history for ${it.title}`, onclick: (e: Event) => { e.stopPropagation(); openHistory(it); } },
    sparkline(it.spark ?? [], { days: SPARK_DAYS }));
  const row = h('div.item-row', { role: 'button', tabindex: '0', 'aria-expanded': String(open), onclick: () => toggle(it.id), onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(it.id); } } },
    productImg(it.imageUrl),
    h('div', null,
      h('div.title', null, it.title),
      h('div.meta', null,
        h('span.price', null, it.priceCents !== null ? money(it.priceCents, it.currency) : 'Checking…'),
        it.wasPriceCents ? h('s.was', null, money(it.wasPriceCents)) : null,
        h('span', { class: `badge ${it.stock}` }, STOCK_LABEL[it.stock]),
        h('span.store', null, it.store),
      ),
      failing ? h('div.problem', null, `⚠ ${STATUS_LABEL[it.lastStatus!] ?? it.lastStatus}${it.failStreak > 1 ? ` (${it.failStreak} checks in a row)` : ''}`) : null,
    ),
    spark,
  );
  return h('li.item', { dataset: { item: String(it.id) } }, row, open ? details(it) : null);
}

function toggle(id: number) { openItemId = openItemId === id ? null : id; renderList(); }

function openHistory(it: Item) {
  void chrome.tabs.create({ url: chrome.runtime.getURL(`history.html?group=${it.groupId}&item=${it.id}`) });
}

function details(it: Item): HTMLElement {
  const msg = h('div', { role: 'status', 'aria-live': 'polite' });
  const save = async (body: object) => {
    try { const u = await api.updateItem(it.id, body); items = items.map((x) => (x.id === u.id ? { ...u, spark: x.spark } : x)); }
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

  const checkBtn = h('button', null, 'Check now');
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
    try { await api.deleteItem(it.id); items = items.filter((x) => x.id !== it.id); openItemId = null; renderList(); renderTrack(); }
    catch (e) { msg.replaceChildren(h('div', { class: 'notice error' }, (e as Error).message)); }
  });

  return h('div.details', null,
    h('div.settings', null,
      h('label', null, anyDrop, 'Alert on any price drop'), h('span'),
      h('label', null, 'Big-drop alert (high priority) at'), h('label', null, threshold, '%'),
      h('label', null, back, 'Alert when back in stock'), h('span'),
    ),
    h('div.when', null, `Checked ${ago(it.lastCheckedAt)}${it.lastError ? ` · ${it.lastError}` : ''} · next check ${new Date(it.nextCheckAt).toLocaleString('en-AU', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`),
    h('div.actions', null,
      checkBtn,
      h('button', { onclick: () => openHistory(it) }, 'History'),
      h('button', { onclick: () => void chrome.tabs.create({ url: it.url }) }, 'Open page'),
      h('span.spacer'),
      del,
    ),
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
