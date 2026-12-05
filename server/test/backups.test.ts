import { chmodSync, existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, test } from 'vitest';
import { Backups, partsIn, zonedInstant } from '../src/backups.ts';
import { openDb } from '../src/db.ts';
import { Repo } from '../src/repo.ts';
import type { Alert } from '../src/alerts.ts';
import { newItem, silentLog, testConfig } from './helpers.ts';

let dir: string;
let repo: Repo;
let sent: Alert[];
const mk = (over: Record<string, string> = {}) => new Backups(repo, testConfig({ BACKUP_DIR: dir, ...over }), async (a) => { sent.push(a); }, silentLog);
/** 2026-12-05 at hh:mm in Sydney (AEDT, UTC+11). */
const syd = (hh: number, mm: number, d = 5) => zonedInstant(2026, 12, d, hh, mm, 'Australia/Sydney');
const autos = () => readdirSync(dir).filter((f) => f.startsWith('pricewatch-auto-')).sort();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pw-backups-'));
  // A real file database: backup() copies pages from it.
  repo = new Repo(openDb(join(mkdtempSync(join(tmpdir(), 'pw-db-')), 'pricewatch.db')));
  repo.createItem(newItem());
  sent = [];
});

describe('time zone helpers', () => {
  test('local time in Sydney, both sides of daylight saving', () => {
    expect(syd(3, 30).toISOString()).toBe('2026-12-04T16:30:00.000Z'); // AEDT +11
    expect(zonedInstant(2026, 6, 1, 3, 30, 'Australia/Sydney').toISOString()).toBe('2026-05-31T17:30:00.000Z'); // AEST +10
    // DST ends on 2026-04-05 (03:00 → 02:00): 03:30 is after the change, +10.
    expect(zonedInstant(2026, 4, 5, 3, 30, 'Australia/Sydney').toISOString()).toBe('2026-04-04T17:30:00.000Z');
    // DST starts on 2026-10-04 (02:00 → 03:00): 03:30 exists, +11.
    expect(zonedInstant(2026, 10, 4, 3, 30, 'Australia/Sydney').toISOString()).toBe('2026-10-03T16:30:00.000Z');
    expect(partsIn(syd(3, 30), 'Australia/Sydney')).toMatchObject({ y: 2026, m: 12, d: 5, hh: 3, mm: 30 });
  });
});

describe('nightly backups', () => {
  test('once a day at 03:30 Sydney time (or the first minute after, if the server was off)', async () => {
    const b = mk();
    expect(await b.tick(syd(3, 29))).toBeNull();
    expect(b.status(syd(3, 29)).nextAt).toBe(syd(3, 30).toISOString());
    const info = (await b.tick(syd(3, 30)))!;
    expect(info.file).toBe('pricewatch-auto-20261205-033000.db');
    expect(info.bytes).toBeGreaterThan(0);
    expect(await b.tick(syd(3, 31))).toBeNull();
    expect(await b.tick(syd(23, 59))).toBeNull();
    expect(b.status(syd(4, 0))).toMatchObject({ enabled: true, keep: 14, last: info, error: null, nextAt: syd(3, 30, 6).toISOString() });
    // Off at 03:30 the next day, started at 09:00: backs up then.
    expect((await b.tick(syd(9, 0, 6)))!.file).toBe('pricewatch-auto-20261206-090000.db');
    expect(autos()).toHaveLength(2);
    expect(sent).toEqual([]);
  });

  test('"Back up now" counts as the day\'s backup', async () => {
    const b = mk();
    await b.runNow(syd(1, 0));
    expect(await b.tick(syd(3, 30))).toBeNull();
    expect(b.status(syd(3, 31)).nextAt).toBe(syd(3, 30, 6).toISOString());
    expect(autos()).toHaveLength(1);
  });

  test('after a restore (no record of the last backup), the newest copy in the folder is shown', async () => {
    const info = await mk().runNow(syd(10, 0));
    repo.db.prepare("DELETE FROM settings WHERE key = 'backup.last'").run();
    expect(mk().status().last).toMatchObject({ file: info.file, bytes: info.bytes });
  });

  test('the copy is a working database, readable by your group only', async () => {
    const info = await mk().runNow(syd(10, 0));
    const path = join(dir, info.file);
    expect(statSync(path).mode & 0o777).toBe(0o640);
    const copy = new DatabaseSync(path, { readOnly: true });
    expect(copy.prepare('SELECT title FROM items').all()).toEqual([{ title: 'Thing' }]);
    copy.close();
    expect(readdirSync(dir)).toEqual([info.file]); // nothing else: no .partial, -wal or -shm
    // Restored, the server opens it in WAL mode again.
    const restored = openDb(path);
    expect(restored.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    restored.close();
  });

  test('keeps the newest BACKUP_KEEP automatic copies; manual ones are never touched', async () => {
    writeFileSync(join(dir, 'pricewatch-20261101-120000.db'), 'manual copy');
    const b = mk({ BACKUP_KEEP: '3' });
    for (let d = 1; d <= 5; d++) await b.tick(zonedInstant(2026, 12, d, 3, 30, 'Australia/Sydney'));
    expect(autos()).toEqual(['pricewatch-auto-20261203-033000.db', 'pricewatch-auto-20261204-033000.db', 'pricewatch-auto-20261205-033000.db']);
    expect(existsSync(join(dir, 'pricewatch-20261101-120000.db'))).toBe(true);
  });

  test('a failure alerts once (high priority), says why, keeps the last good one, and waits for tomorrow', async () => {
    const b = mk();
    await b.tick(syd(3, 30, 4));
    chmodSync(dir, 0o500); // not writable (like a ./backups folder Docker created as root)
    try {
      expect(await b.tick(syd(3, 30))).toBeNull();
      expect(await b.tick(syd(3, 31))).toBeNull(); // no retry every minute
      await expect(b.runNow(syd(8, 0))).rejects.toThrow(/permission denied.*chmod 2775 backups/);
    } finally { chmodSync(dir, 0o700); }
    // One alert a day: the manual retry has the same dedupe key, so the alert log sends it once.
    expect(new Set(sent.map((a) => a.dedupeKey))).toEqual(new Set(['backup:2026-12-05']));
    expect(sent[0]).toMatchObject({ kind: 'backup_failed', priority: 'high', title: 'pricewatch backup failed', dedupeKey: 'backup:2026-12-05' });
    expect(sent[0]!.message).toMatch(/permission denied[\s\S]*The last good backup: pricewatch-auto-20261204-033000\.db/);
    expect(b.status(syd(9, 0))).toMatchObject({ last: { file: 'pricewatch-auto-20261204-033000.db' }, error: { error: expect.stringMatching(/permission denied/) } });
    // Fixed: the next backup clears the error.
    await b.runNow(syd(9, 0));
    expect(b.status(syd(9, 0)).error).toBeNull();
  });

  test('a missing folder is explained; BACKUP_KEEP=0 turns nightly backups off', async () => {
    const b = new Backups(repo, testConfig({ BACKUP_DIR: join(dir, 'nope') }), async (a) => { sent.push(a); }, silentLog);
    await expect(b.runNow(syd(3, 30))).rejects.toThrow(/doesn't exist \(is \.\/backups mounted/);
    const off = mk({ BACKUP_KEEP: '0' });
    expect(await off.tick(syd(3, 30))).toBeNull();
    expect(off.status()).toMatchObject({ enabled: false, nextAt: null });
    expect(autos()).toEqual([]);
  });
});

describe('time zone settings', () => {
  test('BACKUP_TIMEZONE follows TIMEZONE unless set; both are checked', async () => {
    const { loadConfig } = await import('../src/config.ts');
    const base = { API_KEY: 'k'.repeat(16) };
    expect(loadConfig(base)).toMatchObject({ TIMEZONE: 'Australia/Sydney', BACKUP_TIMEZONE: 'Australia/Sydney', FIND_EVERY_DAYS: 30 });
    expect(loadConfig({ ...base, TIMEZONE: 'Australia/Perth' }).BACKUP_TIMEZONE).toBe('Australia/Perth');
    expect(loadConfig({ ...base, TIMEZONE: 'Australia/Perth', BACKUP_TIMEZONE: 'UTC' }).BACKUP_TIMEZONE).toBe('UTC');
    expect(() => loadConfig({ ...base, TIMEZONE: 'Mars/Base' })).toThrow(/TIMEZONE: unknown time zone/);
  });
});
