import { describe, expect, test } from 'vitest';
import { Scheduler } from '../src/scheduler.ts';
import { newItem, ok, silentLog, testConfig, testRepo } from './helpers.ts';
import type { CheckOutcome } from '../src/checker/types.ts';

function setup(over: Record<string, string> = {}) {
  const repo = testRepo();
  const cfg = testConfig(over);
  const calls: string[] = [];
  const pending: ((o: CheckOutcome) => void)[] = [];
  const check = (url: string) => { calls.push(url); return new Promise<CheckOutcome>((r) => pending.push(r)); };
  const s = new Scheduler(repo, cfg, check, silentLog, () => {}, 10_000, () => 0);
  return { repo, cfg, calls, pending, s };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('Scheduler', () => {
  test('runs one check at a time by default, one per domain, oldest due first', async () => {
    const { repo, s, calls, pending } = setup({ CHECK_CONCURRENCY: '2' });
    const past = new Date(Date.now() - 60_000);
    repo.createItem(newItem({ url: 'https://www.jbhifi.com.au/products/a' }), past);
    repo.createItem(newItem({ url: 'https://www.jbhifi.com.au/products/b' }), past);
    repo.createItem(newItem({ url: 'https://www.bunnings.com.au/c_p1', domain: 'bunnings.com.au' }), past);
    expect(s.tick()).toEqual([1, 3]); // a (jbhifi) and c (bunnings); b waits for jbhifi
    expect(calls).toEqual(['https://www.jbhifi.com.au/products/a', 'https://www.bunnings.com.au/c_p1']);
    expect(s.tick()).toEqual([]); // concurrency full
    pending.forEach((r) => r(ok({ priceCents: 1 })));
    await flush(); await flush();
    expect(s.tick()).toEqual([]); // jbhifi must wait DOMAIN_GAP_SECONDS
    expect(s.tick(new Date(Date.now() + 61_000))).toEqual([2]);
  });

  test('respects CHECK_CONCURRENCY=1 across domains', () => {
    const { repo, s } = setup();
    const past = new Date(Date.now() - 60_000);
    repo.createItem(newItem({ url: 'https://www.jbhifi.com.au/products/a' }), past);
    repo.createItem(newItem({ url: 'https://www.bunnings.com.au/c_p1', domain: 'bunnings.com.au' }), past);
    expect(s.tick()).toEqual([1]);
  });

  test('items not yet due are left alone; a check reschedules ~6 h out', async () => {
    const { repo, s, pending } = setup();
    const { id } = repo.createItem(newItem(), new Date(Date.now() - 1000));
    s.tick();
    pending[0]!(ok({ priceCents: 5 }));
    await flush(); await flush();
    const next = new Date(repo.item(id)!.next_check_at).getTime();
    expect(next - Date.now()).toBeGreaterThan(5.9 * 3_600_000);
    expect(s.tick(new Date(Date.now() + 120_000))).toEqual([]);
  });

  test('checkNow runs immediately, ignoring the domain gap, and returns the result', async () => {
    const { repo, s, pending } = setup();
    const { id } = repo.createItem(newItem(), new Date(Date.now() + 3_600_000));
    const p = s.checkNow(id);
    await flush();
    pending[0]!(ok({ priceCents: 4200 }));
    const ev = await p;
    expect(ev?.trigger).toBe('manual');
    expect(repo.item(id)!.price_cents).toBe(4200);
  });

  test('paused items are skipped', () => {
    const { repo, s } = setup();
    const { id } = repo.createItem(newItem(), new Date(Date.now() - 1000));
    repo.updateItem(id, { paused: 1 });
    expect(s.tick()).toEqual([]);
  });
});
