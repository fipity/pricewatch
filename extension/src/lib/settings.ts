export interface Settings { serverUrl: string; apiKey: string }

export async function getSettings(): Promise<Settings> {
  const s = await chrome.storage.local.get(['serverUrl', 'apiKey']);
  return { serverUrl: (s.serverUrl as string) ?? '', apiKey: (s.apiKey as string) ?? '' };
}

export async function saveSettings(s: Settings) {
  await chrome.storage.local.set({ serverUrl: s.serverUrl, apiKey: s.apiKey });
}

/** "10.0.0.5:8096/" → "http://10.0.0.5:8096". Throws on anything that isn't an http(s) URL. */
export function normaliseServerUrl(input: string): string {
  let v = input.trim();
  if (!/^https?:\/\//i.test(v)) v = 'http://' + v;
  const u = new URL(v);
  if (!/^https?:$/.test(u.protocol)) throw new Error('Use an http:// or https:// address');
  return u.origin + u.pathname.replace(/\/+$/, '');
}

/** The match pattern to request host access for. */
export const originPattern = (serverUrl: string) => new URL(serverUrl).origin + '/*';
