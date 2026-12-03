// Small display pieces shared by the extension popup and the web dashboard.
import { h } from './dom.ts';
import { money, STATUS_LABEL, STOCK_LABEL } from './format.ts';
import type { Item } from './types.ts';

/** Product image, or a plain placeholder if there's none or it fails to load. */
export const productImg = (src: string | null | undefined) => {
  if (!src) return h('div.noimg', { 'aria-hidden': 'true' });
  const img = h('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => img.replaceWith(h('div.noimg', { 'aria-hidden': 'true' })), { once: true });
  return img;
};

export const stockBadge = (it: Item) => h('span', { class: `badge ${it.stock}` }, STOCK_LABEL[it.stock]);

/** "⚠ Blocked by the site (3 checks in a row)" when the last check failed. */
export function problemLine(it: Item) {
  const failing = it.lastStatus && it.lastStatus !== 'ok';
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
