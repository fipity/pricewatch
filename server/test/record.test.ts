import { describe, expect, test } from 'vitest';
import { recordCheck } from '../src/record.ts';
import { fail, newItem, ok, testConfig, testRepo } from './helpers.ts';

const cfg = testConfig();
const t0 = new Date('2026-12-01T00:00:00Z');
const at = (h: number) => new Date(t0.getTime() + h * 3_600_000);

describe('recordCheck', () => {
  test('first server check sets the baseline and a history row', () => {
    const repo = testRepo();
    const item = repo.createItem(newItem({ seen: { priceCents: 15900, stock: 'in_stock' } }), t0);
    const ev = recordCheck(repo, cfg, item.id, ok({ priceCents: 14900 }), 'added', t0, at(0))!;
    expect(ev.baseline).toBe(true);
    expect(ev.prev).toBeUndefined(); // the extension's observation is not a server baseline
    expect(ev.item).toMatchObject({ price_cents: 14900, stock: 'in_stock', last_status: 'ok', fail_streak: 0 });
    expect(ev.item.baseline_at).toBe(at(0).toISOString());
    expect(repo.history(item.id).map((h) => [h.source, h.price_cents])).toEqual([['extension', 15900], ['server', 14900]]);
    expect(ev.item.next_check_at).toBe(at(6).toISOString());
  });

  test('checks keep a reader-set title current, never an edited one', () => {
    const repo = testRepo();
    const { id } = repo.createItem(newItem({ title: 'Home', titleFromPage: true }), t0);
    recordCheck(repo, cfg, id, ok({ priceCents: 6995, title: 'Logo Interlock Knit Boxy T-Shirt' }), 'schedule', at(0), at(0));
    expect(repo.item(id)!.title).toBe('Logo Interlock Knit Boxy T-Shirt');
    repo.updateItem(id, { title: 'My tee', title_edited: 1 });
    recordCheck(repo, cfg, id, ok({ priceCents: 6995, title: 'Logo Interlock Knit Boxy T-Shirt' }), 'schedule', at(6), at(6));
    expect(repo.item(id)!.title).toBe('My tee');
  });

  test('history only grows when price or stock changes', () => {
    const repo = testRepo();
    const { id } = repo.createItem(newItem(), t0);
    recordCheck(repo, cfg, id, ok({ priceCents: 1000 }), 'added', t0, at(0));
    const same = recordCheck(repo, cfg, id, ok({ priceCents: 1000 }), 'schedule', at(6), at(6))!;
    expect(same.historyId).toBeUndefined();
    expect(same.baseline).toBe(false);
    const drop = recordCheck(repo, cfg, id, ok({ priceCents: 900 }), 'schedule', at(12), at(12))!;
    expect(drop.historyId).toBeDefined();
    expect(drop.prev).toEqual({ priceCents: 1000, stock: 'in_stock' });
    expect(drop.next).toEqual({ priceCents: 900, stock: 'in_stock' });
    recordCheck(repo, cfg, id, ok({ priceCents: 900, stock: 'out_of_stock' }), 'schedule', at(18), at(18));
    expect(repo.history(id).map((h) => [h.price_cents, h.stock])).toEqual([[1000, 'in_stock'], [900, 'in_stock'], [900, 'out_of_stock']]);
    expect(repo.db.prepare('SELECT COUNT(*) AS n FROM checks').get()).toEqual({ n: 4 });
  });

  test('an out-of-stock page with no price is a successful check, keeping the last price', () => {
    const repo = testRepo();
    const { id } = repo.createItem(newItem(), t0);
    recordCheck(repo, cfg, id, ok({ priceCents: 5000 }), 'added', t0, at(0));
    const oos = { ...fail('price_not_found'), result: { ok: false, error: 'price_not_found' as const, extractor: 'x', store: 'x', product: { stock: 'out_of_stock' as const }, sources: {}, version: '1' } };
    const ev = recordCheck(repo, cfg, id, oos, 'schedule', at(6), at(6))!;
    expect(ev.outcome.status).toBe('ok');
    expect(ev.item).toMatchObject({ price_cents: 5000, stock: 'out_of_stock', fail_streak: 0 });
    expect(repo.lastHistory(id)).toMatchObject({ price_cents: null, stock: 'out_of_stock' });
  });

  test('failures retry with backoff, then count towards the broken streak', () => {
    const repo = testRepo();
    const { id } = repo.createItem(newItem(), t0);
    let ev = recordCheck(repo, cfg, id, fail('timeout'), 'schedule', t0, at(0))!;
    expect(ev).toMatchObject({ retrying: true, becameBroken: false });
    expect(ev.item).toMatchObject({ retry_attempt: 1, fail_streak: 0, next_check_at: new Date(t0.getTime() + 30_000).toISOString() });
    ev = recordCheck(repo, cfg, id, fail('timeout'), 'retry', t0, at(0))!;
    expect(ev.item).toMatchObject({ retry_attempt: 2, next_check_at: new Date(t0.getTime() + 120_000).toISOString() });
    ev = recordCheck(repo, cfg, id, fail('price_not_found'), 'retry', t0, at(0))!;
    expect(ev).toMatchObject({ retrying: false, becameBroken: false });
    expect(ev.item).toMatchObject({ retry_attempt: 0, fail_streak: 1, last_status: 'price_not_found', next_check_at: at(6).toISOString() });
  });

  test('the third failed check in a row flags the item as broken once', () => {
    const repo = testRepo();
    const { id } = repo.createItem(newItem(), t0);
    const c = testConfig({ RETRY_DELAYS_SECONDS: '' });
    expect(c.RETRY_DELAYS_SECONDS).toEqual([]);
    const evs = [1, 2, 3].map((h) => recordCheck(repo, c, id, fail('blocked'), 'schedule', at(h), at(h))!);
    expect(evs.map((e) => e.becameBroken)).toEqual([false, false, true]);
    expect(evs[2]!.item.fail_streak).toBe(3);
    recordCheck(repo, c, id, ok({ priceCents: 100 }), 'schedule', at(4), at(4));
    expect(repo.item(id)).toMatchObject({ fail_streak: 0, broken_alerted: 0 });
  });

  test('manual checks do not schedule retries', () => {
    const repo = testRepo();
    const { id } = repo.createItem(newItem(), t0);
    const ev = recordCheck(repo, cfg, id, fail('nav_error'), 'manual', t0, at(0))!;
    expect(ev.retrying).toBe(false);
    expect(ev.item.fail_streak).toBe(1);
  });

  test('fills missing details from the page but keeps the title the user confirmed', () => {
    const repo = testRepo();
    const { id } = repo.createItem(newItem({ title: 'My name for it' }), t0);
    recordCheck(repo, cfg, id, ok({ priceCents: 100, title: 'Page title', gtin: '123', imageUrl: 'https://x/i.jpg' }), 'added', t0, at(0));
    expect(repo.item(id)).toMatchObject({ title: 'My name for it', gtin: '123', image_url: 'https://x/i.jpg' });
  });

  test('a store named after its domain gets its proper name from the store\'s own extractor', () => {
    const repo = testRepo();
    const site = (extractor: string, store: string) => { const o = ok({ priceCents: 100 }); o.result!.extractor = extractor; o.result!.store = store; return o; };
    const old = repo.createItem(newItem({ url: 'https://www.centrecom.com.au/x', store: 'centrecom.com.au', domain: 'centrecom.com.au' }), t0);
    recordCheck(repo, cfg, old.id, site('generic', 'centrecom.com.au'), 'added', t0, at(0));
    expect(repo.item(old.id)!.store).toBe('centrecom.com.au'); // generic doesn't know better
    recordCheck(repo, cfg, old.id, site('centrecom', 'Centre Com'), 'schedule', t0, at(1));
    expect(repo.item(old.id)!.store).toBe('Centre Com');
    // A name that isn't the domain is never touched.
    const named = repo.createItem(newItem({ url: 'https://www.jbhifi.com.au/y', store: 'JB', domain: 'jbhifi.com.au' }), t0);
    recordCheck(repo, cfg, named.id, site('jbhifi', 'JB Hi-Fi'), 'added', t0, at(0));
    expect(repo.item(named.id)!.store).toBe('JB');
  });

  test('a page that reports its buy box replaces all of it; other pages only add a marketplace flag', () => {
    const repo = testRepo();
    const { id } = repo.createItem(newItem(), t0);
    recordCheck(repo, cfg, id, ok({ priceCents: 52900, seller: 'Prismtek', marketplace: true, availability: 'Only 2 left in stock' }), 'added', t0, at(0));
    expect(repo.item(id)).toMatchObject({ seller: 'Prismtek', ships_from: null, marketplace: 1, availability: 'Only 2 left in stock' });
    recordCheck(repo, cfg, id, ok({ priceCents: 49900, seller: 'Amazon AU', marketplace: false, availability: 'In stock' }), 'schedule', at(6), at(6));
    expect(repo.item(id)).toMatchObject({ seller: 'Amazon AU', marketplace: 0, availability: 'In stock' });
    // A reading without a buy box (another store's reader, say) leaves it alone.
    recordCheck(repo, cfg, id, ok({ priceCents: 49900 }), 'schedule', at(12), at(12));
    expect(repo.item(id)).toMatchObject({ seller: 'Amazon AU', marketplace: 0, availability: 'In stock' });
    // Bunnings-style: just the flag.
    recordCheck(repo, cfg, id, ok({ priceCents: 49900, marketplace: true }), 'schedule', at(18), at(18));
    expect(repo.item(id)).toMatchObject({ seller: 'Amazon AU', marketplace: 1 });
  });
});
