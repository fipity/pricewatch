import { beforeEach, describe, expect, test } from 'vitest';
import { Watchdog, type BrowserHealth } from '../src/watchdog.ts';
import { Alerter, type Alert } from '../src/alerts.ts';
import { recordCheck } from '../src/record.ts';
import type { Repo } from '../src/repo.ts';
import { fail, newItem, ok, silentLog, testConfig, testRepo } from './helpers.ts';

const H = 3_600_000;
const T0 = new Date('2026-12-05T00:00:00.000Z');
const at = (hours: number) => new Date(T0.getTime() + hours * H);
const cfg = testConfig();

let repo: Repo;
let sent: Alert[];
let browser: BrowserHealth;
let ids: Record<string, number>;
const dog = (over: Partial<typeof cfg> = {}, startedAt = at(-48)) =>
  new Watchdog(repo, { ...cfg, ...over }, () => browser, async (a) => { sent.push(a); }, silentLog, startedAt);
/** A check row for a store's item, `hours` from T0. */
const check = (store: string, hours: number, status = 'ok') =>
  repo.db.prepare("INSERT INTO checks (item_id, started_at, duration_ms, status, attempt, trigger) VALUES (?, ?, 1, ?, 1, 'schedule')").run(ids[store]!, at(hours).toISOString(), status);
/** Items checked fine, and next due in the future. */
/** A bad night: 4 timeouts at every store in the half hour before T0 (16 of 20 checks: 80 %). */
const badNight = () => { for (const s of Object.keys(ids)) for (let i = 0; i < 4; i++) check(s, -0.5 + i * 0.1, 'timeout'); };
const healthy = (hours: number) => { for (const s of Object.keys(ids)) check(s, hours); repo.db.prepare('UPDATE items SET next_check_at = ?').run(at(hours + 6).toISOString()); };

beforeEach(() => {
  repo = testRepo();
  sent = [];
  browser = { lastError: null, lastOkAt: null };
  ids = {};
  for (const d of ['jbhifi.com.au', 'officeworks.com.au', 'bunnings.com.au', 'amazon.com.au']) {
    ids[d] = repo.createItem(newItem({ url: `https://www.${d}/p/1`, domain: d }), at(-72)).id;
  }
  healthy(-1);
});

describe('watchdog', () => {
  test('quiet when checks work', async () => {
    check('jbhifi.com.au', -0.5, 'blocked');
    expect(await dog().evaluate(at(0))).toMatchObject({ unwell: false, reasons: [] });
    expect(sent).toEqual([]);
  });

  test('most checks failing at 3+ stores: one high-priority alert, then quiet while it lasts', async () => {
    for (const [s, st] of [['jbhifi.com.au', 'timeout'], ['officeworks.com.au', 'timeout'], ['bunnings.com.au', 'nav_error'], ['amazon.com.au', 'timeout']] as const) {
      check(s, -0.4, st); check(s, -0.3, st);
    }
    // 8 failed + 4 fine an hour ago = 67 %: not yet.
    const w = dog();
    expect((await w.evaluate(at(0))).unwell).toBe(false);
    for (const s of Object.keys(ids)) check(s, -0.2, 'timeout'); // 12 of 16 = 75 %
    expect((await w.evaluate(at(0))).unwell).toBe(false);
    for (const s of Object.keys(ids)) check(s, -0.1, 'timeout'); // 16 of 20 = 80 %
    const h = await w.evaluate(at(0));
    expect(h).toMatchObject({ unwell: true, since: at(0).toISOString(), reasons: ['failing'] });
    expect(h.details).toEqual(['16 of the last 20 checks failed (timeout, nav_error), at 4 stores.']);
    expect(sent).toEqual([expect.objectContaining({ kind: 'unwell', priority: 'high', itemId: null, title: 'pricewatch is unwell' })]);
    expect(sent[0]!.message).toBe('16 of the last 20 checks failed (timeout, nav_error), at 4 stores.\nAlerts about single listings are held until it\'s working again.');
    expect((await w.evaluate(at(0.25))).unwell).toBe(true);
    expect(sent).toHaveLength(1);
    expect(w.state().unwell).toBe(true); // kept in the database (survives a restart)
    expect(dog().unwell).toBe(true);
  });

  test('one store failing (its page changed) is not the server being unwell', async () => {
    for (let i = 0; i < 10; i++) check('jbhifi.com.au', -0.5 + i * 0.01, 'price_not_found');
    expect((await dog().evaluate(at(0))).unwell).toBe(false);
  });

  test('working again: needs good checks at 3 stores since; the bad hours still in the window don\'t count', async () => {
    badNight();
    const w = dog();
    expect((await w.evaluate(at(0))).unwell).toBe(true);
    check('jbhifi.com.au', 0.5);
    check('officeworks.com.au', 0.6);
    expect((await w.evaluate(at(1))).unwell).toBe(true); // 2 stores so far
    check('bunnings.com.au', 1.2);
    expect((await w.evaluate(at(1.5))).unwell).toBe(false);
    expect(sent.map((a) => [a.kind, a.priority, a.title])).toEqual([['unwell', 'high', 'pricewatch is unwell'], ['recovered', 'default', 'pricewatch is working again']]);
    expect(sent[1]!.message).toBe('Checks are working again (it was unwell for about 2 hours).');
  });

  test('still failing after it became unwell keeps it unwell, with fresh details', async () => {
    badNight();
    const w = dog();
    await w.evaluate(at(0));
    for (const s of Object.keys(ids)) check(s, 0.5, 'blocked');
    check('jbhifi.com.au', 0.6);
    const h = await w.evaluate(at(1));
    // Judged on the checks since it became unwell: 4 of 5 failed, at 4 stores.
    expect(h).toMatchObject({ unwell: true, since: at(0).toISOString(), reasons: ['failing'], details: ['4 of the last 5 checks failed (blocked), at 4 stores.'] });
    expect(sent).toHaveLength(1);
  });

  test('nothing has worked for 12 hours while listings wait', async () => {
    repo.db.prepare('UPDATE items SET next_check_at = ?').run(at(5).toISOString());
    // The last good check was an hour before T0; due from 5 h. At 10.5 h: not yet 12 h.
    expect((await dog().evaluate(at(10.5))).unwell).toBe(false);
    const h = await dog().evaluate(at(11.2));
    expect(h).toMatchObject({ unwell: true, reasons: ['stale'], details: ['No check has worked for 12 hours, and 4 listings are waiting.'] });
  });

  test('stale: not in the first hour after a start, not with the scheduler off, not when nothing is due or all paused', async () => {
    repo.db.prepare('UPDATE items SET next_check_at = ?').run(at(5).toISOString());
    expect((await dog({}, at(12.5)).evaluate(at(13))).unwell).toBe(false); // just started: catching up
    expect((await dog({ SCHEDULER: 'off' }).evaluate(at(13))).unwell).toBe(false);
    repo.db.prepare('UPDATE items SET next_check_at = ?').run(at(20).toISOString());
    expect((await dog().evaluate(at(13))).unwell).toBe(false);
    repo.db.prepare('UPDATE items SET paused = 1, next_check_at = ?').run(at(5).toISOString());
    expect((await dog().evaluate(at(13))).unwell).toBe(false);
  });

  test('Chromium won\'t start', async () => {
    browser = { lastError: { at: at(-0.1).toISOString(), message: 'browserType.launch: Failed to launch chromium because executable doesn\'t exist\nmore' }, lastOkAt: at(-2).toISOString() };
    const h = await dog().evaluate(at(0));
    expect(h).toMatchObject({ unwell: true, reasons: ['chromium'] });
    expect(h.details[0]).toMatch(/^The server's browser \(Chromium\) won't start: browserType.launch: Failed to launch/);
    // It started again later: no longer a reason.
    browser = { ...browser, lastOkAt: at(0.1).toISOString() };
    expect(dog().problems(at(0.2)).reasons).toEqual([]);
  });

  test('tick looks every 15 minutes', async () => {
    const w = dog();
    badNight();
    expect((await w.tick(at(0))).unwell).toBe(true);
    for (const s of Object.keys(ids)) check(s, 0.05);
    expect((await w.tick(at(0.1))).unwell).toBe(true); // 6 minutes later: not looked
    expect((await w.tick(at(0.26))).unwell).toBe(false);
  });
});

describe('broken alerts while unwell', () => {
  test('held (one alert about the cause, not one per listing), and sent later if the listing still fails', async () => {
    const c = testConfig({ RETRY_DELAYS_SECONDS: '', BROKEN_AFTER_FAILURES: '1' });
    const w = new Watchdog(repo, c, () => browser, async (a) => { sent.push(a); }, silentLog, at(-48));
    const alerter = new Alerter(repo, c, async (a) => { sent.push(a); }, silentLog);
    alerter.setHoldBroken(() => w.holdBroken(at(0)));
    // A bad night: most checks failing at 4 stores.
    badNight();
    const jb = ids['jbhifi.com.au']!;
    const ev = recordCheck(repo, c, jb, fail('timeout'), 'schedule', at(0), at(0))!;
    expect(ev.becameBroken).toBe(true);
    await alerter.onCheck(ev);
    expect(sent.map((a) => a.kind)).toEqual(['unwell']); // checked right then, not at the next 15-minute mark
    expect(repo.item(jb)!.broken_alerted).toBe(0);

    // Well again, but this listing still fails: now its own alert goes out.
    for (const s of Object.keys(ids)) if (s !== 'jbhifi.com.au') check(s, 1);
    await w.evaluate(at(1.5));
    alerter.setHoldBroken(() => w.holdBroken(at(2)));
    await alerter.onCheck(recordCheck(repo, c, jb, fail('price_not_found'), 'schedule', at(2), at(2))!);
    expect(sent.map((a) => a.kind)).toEqual(['unwell', 'recovered', 'broken']);
    expect(repo.item(jb)!.broken_alerted).toBe(1);
  });

  test('a single broken listing on a normal day alerts as before', async () => {
    const c = testConfig({ RETRY_DELAYS_SECONDS: '', BROKEN_AFTER_FAILURES: '1' });
    const w = new Watchdog(repo, c, () => browser, async (a) => { sent.push(a); }, silentLog, at(-48));
    const alerter = new Alerter(repo, c, async (a) => { sent.push(a); }, silentLog);
    alerter.setHoldBroken(() => w.holdBroken(at(0)));
    await alerter.onCheck(recordCheck(repo, c, ids['bunnings.com.au']!, ok({ priceCents: 1 }), 'schedule', at(0), at(0))!);
    await alerter.onCheck(recordCheck(repo, c, ids['jbhifi.com.au']!, fail('price_not_found'), 'schedule', at(0), at(0))!);
    expect(sent.map((a) => a.kind)).toEqual(['broken']);
  });
});
