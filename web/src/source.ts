import { ApiError, useApiSource } from '../../extension/src/lib/api.ts';

/**
 * The dashboard is served by the pricewatch server, so the API is same-origin
 * (no address to set, no CORS). The key is kept in this browser's localStorage.
 */
const KEY = 'pricewatch.apiKey';
export const getKey = () => localStorage.getItem(KEY) ?? '';
export const setKey = (k: string) => localStorage.setItem(KEY, k);
export const clearKey = () => localStorage.removeItem(KEY);

useApiSource({
  settings: async () => ({ serverUrl: '', apiKey: getKey() }),
  notConfigured: 'Sign in on the dashboard first.',
  badKey: 'The server rejected the API key. Sign out on the dashboard and enter it again.',
});

export { ApiError };
