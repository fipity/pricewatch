// Background service worker. For now one job: notice when the laptop updater
// (extension/updater) has put a new build into this unpacked folder, and
// reload so it takes effect. An unpacked extension's files are read from disk,
// so build.json shows the build on disk while __BUILD_ID__ is the one running.
import { BUILD_ID } from '../lib/build.ts';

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

// The options page's "Check for update now" (and the tests) ask directly.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'check-build') { void checkBuild().then(reply); return true; }
  return false;
});
