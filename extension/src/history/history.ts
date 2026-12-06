import '../lib/base.css';
import './history.css';
import { CategoryScale, Chart, LinearScale, LineController, LineElement, PointElement, Tooltip, type Plugin, type TooltipItem } from 'chart.js';
import { api, ApiError } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import { dateLabel, dateLong, money, STOCK_LABEL } from '../lib/format.ts';
import { isDark, seriesStyle } from '../lib/palette.ts';
import type { GroupHistory, Range, Series } from '../lib/types.ts';
import { buildGrid, changes, type Grid } from './grid.ts';
import { seasonLine } from '../lib/bits.ts';

Chart.register(LineController, LineElement, PointElement, LinearScale, CategoryScale, Tooltip);
Chart.defaults.font.family = getComputedStyle(document.documentElement).fontFamily;

const params = new URLSearchParams(location.search);
const groupId = Number(params.get('group'));
/** Compare mode: ?compare=1,5,7 puts several products on one chart (one line per store listing). */
const compareIds = (params.get('compare') ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 8);
const comparing = compareIds.length > 0;
/** 'pct': each line as % change from its first price in the range (products at very different prices). */
let scale: 'price' | 'pct' = comparing && params.get('scale') === 'pct' ? 'pct' : 'price';
const query = (r: Range) => (comparing ? `?compare=${compareIds.join(',')}&range=${r}${scale === 'pct' ? '&scale=pct' : ''}` : `?group=${groupId}&item=${params.get('item') ?? ''}&range=${r}`);
const app = document.getElementById('app')!;
let range: Range = (['30', '60', '120', 'all'].includes(params.get('range') ?? '') ? (params.get('range') === 'all' ? 'all' : Number(params.get('range'))) : 60) as Range;
let data: GroupHistory | undefined;
let chart: Chart<'line', (number | null)[], string> | undefined;
const hidden = new Set<number>(); // series indexes the user switched off

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Vertical line under the cursor (follows the tooltip's active day). */
const crosshair: Plugin<'line'> = {
  id: 'crosshair',
  afterDatasetsDraw(c) {
    const active = c.tooltip?.getActiveElements?.() ?? [];
    if (!active.length) return;
    const x = active[0]!.element.x;
    const { top, bottom } = c.chartArea;
    const ctx = c.ctx;
    ctx.save();
    ctx.strokeStyle = css('--text-secondary');
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
    ctx.restore();
  },
};

/** Store names at the end of each line (up to 4 visible), nudged apart so they don't overlap. */
const endLabels: Plugin<'line'> = {
  id: 'endLabels',
  afterDatasetsDraw(c) {
    const visible = c.data.datasets.map((_, i) => i).filter((i) => c.isDatasetVisible(i));
    if (visible.length > 4 || comparing) return; // compare labels are product names: the legend says them
    const ctx = c.ctx;
    const labels = visible.flatMap((i) => {
      const meta = c.getDatasetMeta(i);
      const data = c.data.datasets[i]!.data as (number | null)[];
      let j = data.length - 1;
      while (j >= 0 && data[j] === null) j--;
      if (j < 0) return [];
      const el = meta.data[j]!;
      return [{ text: String(c.data.datasets[i]!.label), x: el.x, y: el.y }];
    }).sort((a, b) => a.y - b.y);
    for (let k = 1; k < labels.length; k++) if (labels[k]!.y - labels[k - 1]!.y < 14) labels[k]!.y = labels[k - 1]!.y + 14;
    ctx.save();
    ctx.font = `12px ${Chart.defaults.font.family}`;
    ctx.fillStyle = css('--text-primary');
    ctx.textBaseline = 'middle';
    for (const l of labels) ctx.fillText(l.text, l.x + 6, l.y);
    ctx.restore();
  },
};

async function load() {
  app.replaceChildren(h('p.muted', null, 'Loading…'));
  try {
    data = comparing ? await compareHistory() : await api.groupHistory(groupId, range);
    render();
  } catch (e) {
    app.replaceChildren(h('div', { class: 'notice error' }, h('strong', null, 'Couldn’t load the history'), h('div', null, e instanceof ApiError ? e.message : String(e))));
  }
}

/** Several products' histories as one: each line is labelled with its product (and store, if it has several). */
async function compareHistory(): Promise<GroupHistory> {
  const all = await Promise.all(compareIds.map((id) => api.groupHistory(id, range)));
  // Listings that may be a different item stay out of comparisons until resolved.
  const series = all.flatMap((g) => { const own = g.series.filter((s) => !s.flagged); return own.map((s) => ({ ...s, store: own.length > 1 ? `${g.name} · ${s.store}` : g.name })); });
  return { groupId: 0, name: `Comparing ${all.length} product${all.length === 1 ? '' : 's'}`, days: range === 'all' ? 'all' : range, series };
}

/** First price in range per line, for % change. */
const bases = (grid: Grid) => grid.values.map((vals) => vals.find((v) => v !== null) ?? null);
const pct = (v: number, base: number | null) => (base ? (v / base - 1) * 100 : 0);
const pctText = (p: number) => `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p).toFixed(Math.abs(p) < 10 && p !== Math.round(p) ? 1 : 0)}%`;

function lineSwatch(index: number) {
  const { colour, dash } = seriesStyle(index);
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', '26'); svg.setAttribute('height', '10'); svg.setAttribute('aria-hidden', 'true');
  const line = document.createElementNS(NS, 'line');
  Object.entries({ x1: '1', y1: '5', x2: '25', y2: '5', stroke: colour, 'stroke-width': '2.5', 'stroke-dasharray': dash.join(' ') }).forEach(([k, v]) => line.setAttribute(k, v));
  svg.append(line);
  return svg;
}

function render() {
  const d = data!;
  const grid = buildGrid(d.series, range);
  const current = d.series.map((s, i) => ({ s, i, v: grid.values[i]![grid.values[i]!.length - 1] ?? null }));

  // Summary: lowest now, and lowest in the selected range.
  const nowPriced = current.filter((c) => c.v !== null).sort((a, b) => a.v! - b.v!);
  let low: { v: number; store: string; day: Date } | undefined;
  grid.values.forEach((vals, i) => vals.forEach((v, j) => { if (v !== null && (!low || v < low.v)) low = { v, store: d.series[i]!.store, day: grid.days[j]! }; }));
  const lowLabel = range === 'all' ? 'Lowest ever' : `Lowest in the last ${range} days`;
  const summary = comparing ? h('p.summary.muted', null, scale === 'pct' ? '% change from each line’s first price in this range.' : 'Prices of each product, per store.') : h('p.summary', null,
    nowPriced.length ? h('span', null, 'Lowest now: ', h('strong', null, money(nowPriced[0]!.v)), ` at ${nowPriced[0]!.s.store}`) : h('span', null, 'No current price (out of stock or not checked yet)'),
    low ? h('span.muted', null, ` · ${lowLabel}: ${money(low.v)} at ${low.store} on ${dateLabel(low.day)}`) : null,
  );

  const rangeBox = h('div.range', { role: 'group', 'aria-label': 'Date range' },
    ...([30, 60, 120, 'all'] as Range[]).map((r) => h('button', { 'aria-pressed': String(r === range), onclick: () => { range = r; history.replaceState(null, '', query(r)); void load(); } }, r === 'all' ? 'All' : `${r} days`)));

  const scaleBox = comparing ? h('div.range.scale', { role: 'group', 'aria-label': 'Scale' },
    ...(['price', 'pct'] as const).map((sc) => h('button', { 'aria-pressed': String(sc === scale), onclick: () => { scale = sc; history.replaceState(null, '', query(range)); render(); } }, sc === 'price' ? 'Price' : '% change'))) : null;

  const legend = h('div.legend', { role: 'group', 'aria-label': 'Stores (click to show or hide)' },
    ...d.series.map((s, i) => h('button', { 'aria-pressed': String(!hidden.has(i)), title: `Show or hide ${s.store}`, onclick: (e: Event) => toggleSeries(i, e.currentTarget as HTMLButtonElement) },
      lineSwatch(i), h('span.name', null, s.store), h('span.price', null, current[i]!.v !== null ? money(current[i]!.v) : '–'))));

  const canvas = h('canvas', { role: 'img', 'aria-label': `Price history for ${d.name}: ${d.series.map((s, i) => `${s.store} ${current[i]!.v !== null ? money(current[i]!.v) : 'no price'}`).join(', ')}` });
  const hasData = grid.values.some((v) => v.some((x) => x !== null));
  const box = h('div.chart-box', null, hasData ? canvas : h('div.empty-chart', null, 'No price history in this range yet. The server records a point at its first check and whenever the price or stock changes.'));

  const from = grid.days[0]!;
  const rows = changes(d.series, from);
  const table = h('details', null, h('summary', null, `Price changes table (${rows.length})`),
    h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Date'), h('th', null, 'Store'), h('th', null, 'Price'), h('th', null, 'Stock'))),
      h('tbody', null, ...rows.map((r) => h('tr', null, h('td', null, new Date(r.t).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })), h('td', null, r.store), h('td', null, money(r.priceCents)), h('td', null, STOCK_LABEL[r.stock])))),
    ));

  const statsBox = statsTable(d.series);

  app.replaceChildren(
    h('div.head', null,
      h('div', null,
        h('h1', null, d.name),
        comparing ? null : h('div.sub', null, ...d.series.flatMap((s, i) => [i ? ' · ' : '', h('a', { href: s.url, target: '_blank', rel: 'noreferrer' }, s.store)])),
      )),
    summary,
    h('div.controls', null, legend, h('div.control-right', null, scaleBox, rangeBox)),
    box,
    ...(statsBox ? [statsBox] : []),
    table,
  );
  if (hasData) drawChart(canvas, grid);
}

const WINDOW_LABEL = (d: number | 'all') => (d === 'all' ? 'Since tracking began' : d === 365 ? 'Last year' : `Last ${d} days`);
const shortDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

/**
 * Sale patterns per store: low / typical / high for each window. Windows longer
 * than the tracked history are left out, so nothing claims more than it knows.
 */
function statsTable(series: Series[]) {
  const withData = series.filter((s) => s.stats?.since);
  if (!withData.length) return null;
  const block = (s: Series) => {
    const st = s.stats;
    const wins = st.windows.filter((w) => w.complete && w.lowCents !== null);
    const facts = [
      `Tracked ${Math.floor(st.trackedDays)} day${Math.floor(st.trackedDays) === 1 ? '' : 's'} (since ${shortDate(st.since)})`,
      st.currentCents !== null ? `${money(st.currentCents)} since ${shortDate(st.currentSince)}` : 'No current price',
      st.currentCents !== null ? (st.lastThisLowAt ? `last this low ${shortDate(st.lastThisLowAt)}` : st.since !== st.currentSince ? 'never this low before' : null) : null,
    ].filter(Boolean);
    return h('div.stats-store', null,
      h('h3', null, s.store, st.note ? h('span.note', null, st.note) : null),
      h('p.muted', null, facts.join(' · ')),
      seasonLine(st),
      h('table', null,
        h('thead', null, h('tr', null, h('th', null, ''), h('th', null, 'Low'), h('th', null, 'Typical'), h('th', null, 'High'))),
        h('tbody', null, ...wins.map((w) => h('tr', null,
          h('th', { scope: 'row' }, WINDOW_LABEL(w.days)),
          h('td', { title: w.lowAt ? `Lowest on ${shortDate(w.lowAt)}` : '' }, money(w.lowCents)),
          h('td', null, money(w.typicalCents)),
          h('td', null, money(w.highCents)))))));
  };
  return h('section.stats', { 'aria-label': 'Price patterns' },
    h('h2', null, 'Price patterns'),
    h('p.muted.hint', null, '“Typical” is the price it sat at for most of the period. Out-of-stock periods don’t count. Periods longer than the tracked history are left out.'),
    h('div.stats-grid', null, ...withData.map(block)));
}

function toggleSeries(i: number, btn: HTMLButtonElement) {
  if (hidden.has(i)) hidden.delete(i); else hidden.add(i);
  btn.setAttribute('aria-pressed', String(!hidden.has(i)));
  chart?.setDatasetVisibility(i, !hidden.has(i));
  chart?.update();
}

function drawChart(canvas: HTMLCanvasElement, grid: Grid) {
  chart?.destroy();
  const d = data!;
  const text2 = css('--text-secondary');
  const gridColour = isDark() ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)';
  const labels = grid.days.map(dateLabel);
  const base = bases(grid);
  const plot = (v: number | null, i: number) => (v === null ? null : scale === 'pct' ? pct(v, base[i]!) : v / 100);
  chart = new Chart(canvas, {
    type: 'line',
    data: {
      labels,
      datasets: d.series.map((s, i) => {
        const { colour, dash } = seriesStyle(i); // colour follows the store, not its rank
        return {
          label: s.store, data: grid.values[i]!.map((v) => plot(v, i)),
          borderColor: colour, backgroundColor: colour, borderWidth: 2, borderDash: dash,
          stepped: 'before' as const, pointRadius: 0, pointHoverRadius: 4, pointHitRadius: 8, spanGaps: false,
          hidden: hidden.has(i),
        };
      }),
    },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      layout: { padding: { right: d.series.length <= 4 && !comparing ? 96 : 8 } },
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: { grid: { display: false }, border: { color: gridColour }, ticks: { color: text2, maxRotation: 0, autoSkipPadding: 18 } },
        y: { grid: { color: gridColour }, border: { display: false }, ticks: { color: text2, callback: (v) => (scale === 'pct' ? pctText(Number(v)) : money(Math.round(Number(v) * 100))) }, grace: '8%' },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: isDark() ? '#2e3034' : '#ffffff', titleColor: css('--text-primary'), bodyColor: css('--text-primary'), footerColor: css('--text-secondary'),
          borderColor: css('--border'), borderWidth: 1, padding: 10, boxPadding: 4, usePointStyle: true,
          filter: (item) => item.raw !== null && item.raw !== undefined,
          itemSort: (a, b) => (a.raw as number) - (b.raw as number),
          callbacks: {
            title: (items) => (items[0] ? dateLong(grid.days[items[0].dataIndex]!) : ''),
            label: (item: TooltipItem<'line'>) => {
              const cents = grid.values[item.datasetIndex]![item.dataIndex]!;
              return ` ${item.dataset.label}: ${money(cents)}${scale === 'pct' ? ` (${pctText(item.raw as number)})` : ''}`;
            },
            footer: (items) => {
              if (comparing) return ''; // "cheapest" means nothing across different products
              const priced = items.filter((x) => x.raw !== null).sort((a, b) => (a.raw as number) - (b.raw as number));
              if (priced.length < 2) return '';
              const save = Math.round(((priced[priced.length - 1]!.raw as number) - (priced[0]!.raw as number)) * 100);
              return `Cheapest: ${priced[0]!.dataset.label} (save ${money(save)} vs dearest)`;
            },
          },
        },
      },
    },
    plugins: [crosshair, endLabels],
  });
  (window as any).__pricewatchChart = chart; // read by the end-to-end tests
}

if (!groupId && !comparing) app.replaceChildren(h('div', { class: 'notice error' }, 'No product selected. Open history from the pricewatch popup.'));
else void load();
// Light/dark switch: redraw with the other palette steps.
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (data) render(); });
