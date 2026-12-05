import { BUILD_ID } from '../lib/build.ts';
import { installCommand, serverBuild } from '../lib/updates.ts';
import '../lib/base.css';
import './options.css';
import { api, ApiError } from '../lib/api.ts';
import { getSettings, normaliseServerUrl, originPattern, saveSettings } from '../lib/settings.ts';
import { h } from '../lib/dom.ts';

const app = document.getElementById('app')!;
const s = await getSettings();

const url = h('input', { type: 'text', inputmode: 'url', id: 'server-url', placeholder: 'http://192.168.1.10:8096', value: s.serverUrl, autocomplete: 'off', spellcheck: false });
const key = h('input', { type: 'password', id: 'api-key', placeholder: 'API_KEY from the server .env', value: s.apiKey, autocomplete: 'off', spellcheck: false });
const show = h('button', { type: 'button', onclick: () => { key.type = key.type === 'password' ? 'text' : 'password'; show.textContent = key.type === 'password' ? 'Show' : 'Hide'; } }, 'Show');
const out = h('div', { id: 'result', role: 'status', 'aria-live': 'polite' });
const say = (kind: 'ok' | 'error' | 'warn', text: string) => { out.replaceChildren(h('div', { class: `notice ${kind}` }, text)); };

function read() {
  const serverUrl = normaliseServerUrl(url.value);
  const apiKey = key.value.trim();
  if (!apiKey) throw new Error('Enter the API key.');
  url.value = serverUrl;
  return { serverUrl, apiKey };
}

/** Host access for the server is requested here, while the user is clicking. */
async function ensurePermission(serverUrl: string) {
  const origins = [originPattern(serverUrl)];
  if (await chrome.permissions.contains({ origins })) return true;
  return chrome.permissions.request({ origins });
}

async function test(values: { serverUrl: string; apiKey: string }) {
  try {
    const st = await api.status(values);
    say('ok', `Connected to pricewatch ${st.version}. Tracking ${st.items} item${st.items === 1 ? '' : 's'}.`);
    return true;
  } catch (e) {
    say('error', e instanceof ApiError ? e.message : String(e));
    return false;
  }
}

const save = h('button', { class: 'primary', type: 'submit' }, 'Save');
const testBtn = h('button', { type: 'button', id: 'test' }, 'Test connection');
const alertBtn = h('button', { type: 'button', id: 'test-alert' }, 'Send a test alert');

const form = h('form', { onsubmit: async (e: Event) => {
  e.preventDefault();
  try {
    const v = read();
    if (!(await ensurePermission(v.serverUrl))) return say('warn', 'Permission to reach the server was not granted, so the extension can’t talk to it.');
    await saveSettings(v);
    say('ok', 'Saved.');
    await test(v);
  } catch (err) { say('error', (err as Error).message); }
} },
  h('label', { for: 'server-url' }, 'Server address'),
  url,
  h('div.hint', null, 'Your pricewatch server, e.g. ', h('code', null, 'http://<LAN IP>:8096'), ' at home, or your ', h('code', null, 'https://<host>.<tailnet>.ts.net'), ' address from ', h('code', null, 'tailscale serve'), '.'),
  h('label', { for: 'api-key' }, 'API key'),
  h('div.row', null, key, show),
  h('div.hint', null, 'The ', h('code', null, 'API_KEY'), ' value from the server’s ', h('code', null, '.env'), '. Stored only in this browser profile.'),
  h('div.buttons', null, save, testBtn, alertBtn),
);

testBtn.addEventListener('click', async () => {
  try {
    const v = read();
    if (!(await ensurePermission(v.serverUrl))) return say('warn', 'Permission to reach the server was not granted.');
    await test(v);
  } catch (err) { say('error', (err as Error).message); }
});
alertBtn.addEventListener('click', async () => {
  try {
    const r = await api.testAlert();
    say('ok', `Test alert sent to the ntfy topic “${r.topic}”.`);
  } catch (e) { say('error', (e as Error).message); }
});

// ---- updates ----
const upd = h('div', { id: 'update-result', role: 'status', 'aria-live': 'polite' });
const thisBuild = h('div', { id: 'this-build' }, `This extension: ${chrome.runtime.getManifest().version} · build ${BUILD_ID}`);
const serverLine = h('div.hint', { id: 'server-build' });
const checkNow = h('button', { type: 'button', id: 'check-update' }, 'Check for an update now');
checkNow.addEventListener('click', async () => {
  const r = await chrome.runtime.sendMessage({ type: 'check-build' }) as { running: string; onDisk: string | null; reloading: boolean } | undefined;
  upd.replaceChildren(h('div', { class: `notice ${r?.reloading ? 'ok' : 'warn'}` },
    r?.reloading ? `A new build (${r.onDisk}) is on disk: reloading…` : 'The files on disk are this build. The updater brings new ones from the server every 15 minutes.'));
});
async function showServerBuild() {
  const s = await getSettings();
  if (!s.serverUrl) return;
  const b = await serverBuild();
  if (!b) { serverLine.textContent = 'The server doesn’t offer extension updates (older server?).'; return; }
  serverLine.replaceChildren(
    `Server has: ${b.version} · build ${b.build}${b.build === BUILD_ID ? ' (this one)' : ''}. Automatic updates on this computer (Linux): `,
    h('code', null, installCommand(s.serverUrl)), ' (once; see README “Extension updates”).');
}
void showServerBuild();

app.append(
  h('h1', null, h('img', { src: 'icons/48.png', alt: '' }), 'pricewatch options'),
  h('p.muted', null, 'Connect the extension to your self-hosted pricewatch server.'),
  form,
  out,
  h('h2', null, 'Updates'),
  thisBuild, serverLine,
  h('div.buttons', null, checkNow),
  upd,
);
