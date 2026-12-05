// Background service worker. Two jobs:
// 1. Notice when the laptop updater (extension/updater) has put a new build
//    into this unpacked folder, and reload so it takes effect. An unpacked
//    extension's files are read from disk, so build.json shows the build on
//    disk while __BUILD_ID__ is the one running.
// 2. Prices from your browsing: when a tab finishes loading a tracked
//    listing's page, read it and send the reading to the server. Brave only
//    shows this worker the address of pages on stores you allowed.
import { BUILD_ID } from '../lib/build.ts';
import { browseUpdatesOn, listingFor, observeTab, watched } from '../lib/browsing.ts';

const ALARM = 'pricewatch-build-check';

/** Reload when the files on disk are a different build. Returns what it saw. */
export async function checkBuild(): Promise<{ running: string; onDisk: string | null; reloading: boolean }> {
  let onDisk: string | null = null;
  try {
    const r = await fetch(chrome.runtime.getURL('build.json'), { cache: 'no-store' });
    onDisk = ((await r.json()) as { build?: string }).build ?? null;
  } catch { /* mid-swap or missing: try again at the next alarm */ }
  const reloading = !!onDisk && onDisk !== BUILD_ID;
  if (reloading) setTimeout(() => chrome.runtime.reload(), 100); // after answering
  return { running: BUILD_ID, onDisk, reloading };
}

const schedule = () => void chrome.alarms.create(ALARM, { periodInMinutes: 15, delayInMinutes: 1 });
chrome.runtime.onInstalled.addListener(schedule);
chrome.runtime.onStartup.addListener(() => { schedule(); void checkBuild(); });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) void checkBuild(); });

// ---------- prices from your browsing ----------

const WATCH_ALARM = 'pricewatch-watch-refresh';

/** A tab finished loading: if it's a tracked listing, read it. */
export async function onTabLoaded(tabId: number, url: string) {
  if (!/^https?:/.test(url) || !(await browseUpdatesOn())) return null;
  const item = listingFor(url, await watched());
  if (!item) return null;
  return observeTab(tabId, item);
}

// Registered at the top level, so a page load wakes the worker.
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'complete' && tab.url) void onTabLoaded(tabId, tab.url).catch(() => {});
});
chrome.runtime.onInstalled.addListener(() => void chrome.alarms.create(WATCH_ALARM, { periodInMinutes: 30 }));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === WATCH_ALARM) void watched(true); });
// A new server or key: a new list.
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && (c.serverUrl || c.apiKey)) void watched(true); });

// The options page's "Check for update now", the popup (after tracking or
// deleting something) and the tests ask directly.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'check-build') { void checkBuild().then(reply); return true; }
  if (msg?.type === 'watch-refresh') { void watched(true).then((items) => reply({ items: items.length })); return true; }
  return false;
});
