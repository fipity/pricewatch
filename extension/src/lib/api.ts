import { getSettings, originPattern } from './settings.ts';
import type { AlertEntry, ExtractResponse, Find, FindTiming, Group, GroupHistory, Item, LastFind, Range, ServerStatus, StoreSection, Suggestion, BackupStatus, Policies, WeekSummary, SummarySchedule, UserLocation, HomeStores, MemberProgram, SalesInfo, SaleReport, SaleReportHead } from './types.ts';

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

/**
 * Where the server address and key come from. The extension keeps them in
 * chrome.storage and needs host permission; the web dashboard is served by the
 * server itself (same origin, serverUrl '') and keeps the key in localStorage.
 */
export interface ApiSource {
  settings(): Promise<{ serverUrl: string; apiKey: string }>;
  /** Throw an ApiError if the server can't be reached for a reason we can explain. */
  check?(serverUrl: string): Promise<void>;
  notConfigured: string;
  badKey: string;
}

const extensionSource: ApiSource = {
  settings: getSettings,
  async check(serverUrl) {
    if (!(await chrome.permissions.contains({ origins: [originPattern(serverUrl)] }))) {
      throw new ApiError('no_permission', 'The extension needs permission to reach your server. Open Options and press Save.');
    }
  },
  notConfigured: 'Set the server address and API key in Options.',
  badKey: 'The server rejected the API key. Check it in Options.',
};
let source: ApiSource = extensionSource;
export const useApiSource = (s: ApiSource) => { source = s; };

/** Low-level call. `server` lets the options page test values before saving them. */
export async function call<T>(method: string, path: string, body?: unknown, opts: { timeoutMs?: number; server?: { serverUrl: string; apiKey: string } } = {}): Promise<T> {
  const s = opts.server ?? (await source.settings());
  if (!s.apiKey || (!s.serverUrl && source === extensionSource)) throw new ApiError('not_configured', source.notConfigured);
  await source.check?.(s.serverUrl);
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
    const where = s.serverUrl || 'the server';
    throw new ApiError('unreachable', timedOut ? `No answer from ${where} (timed out).` : `Can't reach ${where}. Is the server running, and is this device on your LAN or Tailscale?`);
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new ApiError('unauthorized', source.badKey, 401, data);
  if (res.status === 409) throw new ApiError('exists', data.message ?? 'Already tracked', 409, data);
  if (!res.ok) throw new ApiError('http', data.message ?? `Server error (HTTP ${res.status})`, res.status, data);
  return data as T;
}

export const api = {
  status: (server?: { serverUrl: string; apiKey: string }) => call<ServerStatus>('GET', '/api/status', undefined, { server, timeoutMs: 8000 }),
  /** Back up the database now (the nightly copy, on demand). */
  backupNow: () => call<{ backup: { at: string; file: string; bytes: number }; status: BackupStatus }>('POST', '/api/backups', undefined, { timeoutMs: 60_000 }),
  items: (sparkDays = 60) => call<{ items: Item[] }>('GET', `/api/items?spark=${sparkDays}&stats=1`).then((r) => r.items),
  groups: () => call<{ groups: Group[] }>('GET', '/api/groups').then((r) => r.groups),
  policies: () => call<Policies>('GET', '/api/price-match'),
  /** Your location (private, on your server): for delivery costs and home stores. */
  location: () => call<{ location: UserLocation | null }>('GET', '/api/settings/location').then((r) => r.location),
  setLocation: (loc: { postcode: string; suburb: string } | null) => call<{ location: UserLocation | null }>('PUT', '/api/settings/location', loc).then((r) => r.location),
  saleReports: () => call<{ reports: SaleReportHead[]; next: { name: string; start: string; end: string } }>('GET', '/api/sale-reports'),
  saleReport: (key: string) => call<{ report: SaleReport }>('GET', `/api/sale-reports/${encodeURIComponent(key)}`).then((r) => r.report),
  sales: () => call<SalesInfo>('GET', '/api/sales'),
  setSaleChecking: (v: { enabled: boolean; hours: number }) => call<{ enabled: boolean; hours: number }>('PUT', '/api/settings/sale-checking', v),
  memberships: () => call<{ programs: MemberProgram[] }>('GET', '/api/settings/memberships').then((r) => r.programs),
  setMemberships: (programs: string[]) => call<{ programs: string[] }>('PUT', '/api/settings/memberships', { programs }).then((r) => r.programs),
  homeStores: () => call<HomeStores>('GET', '/api/home-stores'),
  setHomeStore: (chain: string, storeId: string | null) => call<{ choice: string | null }>('PUT', `/api/home-stores/${chain}`, { storeId }),
  summary: (days = 7) => call<{ summary: WeekSummary; schedule: SummarySchedule | null }>('GET', `/api/summary?days=${days}`),
  addItem: (body: unknown) => call<{ item: Item }>('POST', '/api/items', body).then((r) => r.item),
  updateItem: (id: number, body: unknown) => call<{ item: Item }>('PATCH', `/api/items/${id}`, body).then((r) => r.item),
  deleteItem: (id: number) => call<void>('DELETE', `/api/items/${id}`),
  checkNow: (id: number) => call<{ item: Item; check: { status: string; error: string | null } | null }>('POST', `/api/items/${id}/check`, undefined, { timeoutMs: 180_000 }),
  groupHistory: (groupId: number, days: Range) => call<GroupHistory>('GET', `/api/groups/${groupId}/history?days=${days}`),
  suggest: (body: { title: string; gtin?: string | null; mpn?: string | null; url?: string | null }) => call<{ suggestions: Suggestion[] }>('POST', '/api/groups/suggest', body).then((r) => r.suggestions),
  renameGroup: (id: number, name: string) => call<{ group: Group }>('PATCH', `/api/groups/${id}`, { name }).then((r) => r.group),
  setAutoFind: (id: number, on: boolean) => call<{ group: Group }>('PATCH', `/api/groups/${id}`, { autoFind: on }).then((r) => r.group),
  mergeGroups: (intoId: number, fromGroupId: number) => call<{ group: Group }>('POST', `/api/groups/${intoId}/merge`, { fromGroupId }).then((r) => r.group),
  /** "It's the same product" (true), or undo it (false). */
  setIdentityOk: (id: number, ok: boolean) => call<{ item: Item }>('PATCH', `/api/items/${id}`, { identityOk: ok }).then((r) => r.item),
  /** "I bought this": price paid and day default to the current price and today (server's time zone). */
  addPurchase: (itemId: number, body: { priceCents?: number; boughtOn?: string }) => call<{ item: Item }>('POST', `/api/items/${itemId}/purchases`, body).then((r) => r.item),
  deletePurchase: (id: number) => call<{ item: Item }>('DELETE', `/api/purchases/${id}`).then((r) => r.item),
  splitItem: (itemId: number) => call<{ group: Group }>('POST', `/api/items/${itemId}/split`).then((r) => r.group),
  testAlert: () => call<{ ok: boolean; topic: string }>('POST', '/api/alerts/test'),
  alerts: (limit = 50) => call<{ alerts: AlertEntry[] }>('GET', `/api/alerts?limit=${limit}`).then((r) => r.alerts),
  /** Have the server load a page and read it (dashboard "add by URL"). Can take a minute. */
  /** Find at other stores: the store choices for a product, starting a find, reading one, tracking ticked results. */
  findChoices: (groupId: number) => call<{ sections: StoreSection[]; last: LastFind | null; timing: FindTiming }>('GET', `/api/groups/${groupId}/find`),
  startFind: (groupId: number, stores: string[]) => call<{ find: Find }>('POST', `/api/groups/${groupId}/find`, { stores }).then((r) => r.find),
  find: (id: number) => call<{ find: Find }>('GET', `/api/finds/${id}`).then((r) => r.find),
  cancelFind: (id: number) => call<{ find: Find }>('POST', `/api/finds/${id}/cancel`).then((r) => r.find),
  trackFound: (id: number, resultIds: number[]) => call<{ added: Item[]; skipped: number; find: Find; group: Group }>('POST', `/api/finds/${id}/track`, { resultIds }),
  extract: (url: string) => call<ExtractResponse>('POST', '/api/extract', { url }, { timeoutMs: 240_000 }),
};
