import { getSettings, originPattern } from './settings.ts';
import type { Group, GroupHistory, Item, Range, Suggestion } from './types.ts';

export type ApiErrorKind = 'not_configured' | 'no_permission' | 'unreachable' | 'unauthorized' | 'exists' | 'http';

export class ApiError extends Error {
  kind: ApiErrorKind;
  status?: number;
  body?: any;
  constructor(kind: ApiErrorKind, message: string, status?: number, body?: any) {
    super(message);
    this.kind = kind; this.status = status; this.body = body;
  }
}

/** Low-level call. `server` lets the options page test values before saving them. */
export async function call<T>(method: string, path: string, body?: unknown, opts: { timeoutMs?: number; server?: { serverUrl: string; apiKey: string } } = {}): Promise<T> {
  const s = opts.server ?? (await getSettings());
  if (!s.serverUrl || !s.apiKey) throw new ApiError('not_configured', 'Set the server address and API key in Options.');
  if (!(await chrome.permissions.contains({ origins: [originPattern(s.serverUrl)] }))) {
    throw new ApiError('no_permission', 'The extension needs permission to reach your server. Open Options and press Save.');
  }
  let res: Response;
  try {
    res = await fetch(s.serverUrl + path, {
      method,
      headers: { Authorization: `Bearer ${s.apiKey}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
  } catch (e) {
    const timedOut = (e as Error).name === 'TimeoutError';
    throw new ApiError('unreachable', timedOut ? `No answer from ${s.serverUrl} (timed out).` : `Can't reach ${s.serverUrl}. Is the server running, and is this device on your LAN or Tailscale?`);
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new ApiError('unauthorized', 'The server rejected the API key. Check it in Options.', 401, data);
  if (res.status === 409) throw new ApiError('exists', data.message ?? 'Already tracked', 409, data);
  if (!res.ok) throw new ApiError('http', data.message ?? `Server error (HTTP ${res.status})`, res.status, data);
  return data as T;
}

export const api = {
  status: (server?: { serverUrl: string; apiKey: string }) => call<{ ok: boolean; version: string; items: number }>('GET', '/api/status', undefined, { server, timeoutMs: 8000 }),
  items: (sparkDays = 60) => call<{ items: Item[] }>('GET', `/api/items?spark=${sparkDays}&stats=1`).then((r) => r.items),
  groups: () => call<{ groups: Group[] }>('GET', '/api/groups').then((r) => r.groups),
  addItem: (body: unknown) => call<{ item: Item }>('POST', '/api/items', body).then((r) => r.item),
  updateItem: (id: number, body: unknown) => call<{ item: Item }>('PATCH', `/api/items/${id}`, body).then((r) => r.item),
  deleteItem: (id: number) => call<void>('DELETE', `/api/items/${id}`),
  checkNow: (id: number) => call<{ item: Item; check: { status: string; error: string | null } | null }>('POST', `/api/items/${id}/check`, undefined, { timeoutMs: 180_000 }),
  groupHistory: (groupId: number, days: Range) => call<GroupHistory>('GET', `/api/groups/${groupId}/history?days=${days}`),
  suggest: (body: { title: string; gtin?: string | null; mpn?: string | null; url?: string | null }) => call<{ suggestions: Suggestion[] }>('POST', '/api/groups/suggest', body).then((r) => r.suggestions),
  renameGroup: (id: number, name: string) => call<{ group: Group }>('PATCH', `/api/groups/${id}`, { name }).then((r) => r.group),
  mergeGroups: (intoId: number, fromGroupId: number) => call<{ group: Group }>('POST', `/api/groups/${intoId}/merge`, { fromGroupId }).then((r) => r.group),
  splitItem: (itemId: number) => call<{ group: Group }>('POST', `/api/items/${itemId}/split`).then((r) => r.group),
  testAlert: () => call<{ ok: boolean; topic: string }>('POST', '/api/alerts/test'),
};
