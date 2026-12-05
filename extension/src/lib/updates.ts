// Is this extension the server's latest build? (The laptop updater keeps it
// current; this notices when the updater isn't running.)
import { call } from './api.ts';
import { BUILD_ID } from './build.ts';
import { h } from './dom.ts';
import type { ServerStatus } from './types.ts';

export interface ServerBuild { build: string; version: string; builtAt: string; sha256: string; size: number }

/** The server's packed extension, or null (older server, not built there, unreachable). */
export const serverBuild = () => call<ServerBuild>('GET', '/extension/build.json', undefined, { timeoutMs: 8000 }).catch(() => null);

/** Behind for over an hour: the updater (every 15 min) should have caught up by then. */
export const OUT_OF_DATE_MS = 3_600_000;
export function outOfDate(s: ServerBuild | null, now = Date.now()): boolean {
  return !!s && BUILD_ID !== 'dev' && s.build !== BUILD_ID && now - Date.parse(s.builtAt) > OUT_OF_DATE_MS;
}

export const installCommand = (serverUrl: string) => `curl -fsS ${serverUrl}/extension/install.sh | sh`;

/** Notices for the popup: pricewatch unwell (red), last backup failed (yellow), extension out of date (yellow). */
export function serverNotices(status: ServerStatus | null, build: ServerBuild | null, serverUrl: string, openDashboard: (hash: string) => void): HTMLElement[] {
  const out: HTMLElement[] = [];
  const hl = status?.health;
  if (hl?.unwell) {
    out.push(h('div', { class: 'notice error health', role: 'alert' },
      h('strong', null, 'pricewatch is unwell'),
      ...hl.details.map((d) => h('div', null, d)),
      h('div.small', null, 'Alerts about single listings are held until checks work again.')));
  }
  if (status?.backup?.error) {
    out.push(h('div', { class: 'notice warn backup' },
      h('strong', null, 'The last backup failed. '), status.backup.error.error,
      h('div.actions', null, h('button', { onclick: () => openDashboard('#/alerts') }, 'Open the dashboard'))));
  }
  if (outOfDate(build, Date.now())) {
    const cmd = installCommand(serverUrl);
    out.push(h('div', { class: 'notice warn update' },
      h('strong', null, `This extension is out of date (server has ${build!.version}). `),
      'Is the updater running on this computer? To set it up or repair it, run:',
      h('code.cmd', null, cmd),
      h('div.actions', null, h('button', { onclick: (e: Event) => { void navigator.clipboard.writeText(cmd); (e.target as HTMLButtonElement).textContent = 'Copied'; } }, 'Copy command'))));
  }
  return out;
}
