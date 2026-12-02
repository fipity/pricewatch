import { describe, expect, test } from 'vitest';
import { Alerter, decideAlerts, type Alert } from '../src/alerts.ts';
import { recordCheck } from '../src/record.ts';
import { fail, newItem, ok, silentLog, testConfig, testRepo } from './helpers.ts';
import type { CheckOutcome } from '../src/checker/types.ts';
import type { Stock } from '@pricewatch/shared';

const cfg = testConfig({ RETRY_DELAYS_SECONDS: '' });

/** An item plus helpers to feed it checks and collect what gets sent. */
function tracked(over: Parameters<typeof newItem>[0] = {}) {
  const repo = testRepo();
  const sent: Alert[] = [];
  let down = false;
  const alerter = new Alerter(repo, cfg, async (a) => { if (down) throw new Error('ntfy HTTP 503'); sent.push(a); }, silentLog);
  const { id } = repo.createItem(newItem({ title: 'Google TV Streamer 4K', ...over }));
  let h = 0;
  const run = async (o: CheckOutcome) => {
    h++;
    const t = new Date(Date.UTC(2026, 11, 1, h));
    const ev = recordCheck(repo, cfg, id, o, 'schedule', t, t)!;
    return alerter.onCheck(ev);
  };
  const price = (cents: number | null, stock: Stock = 'in_stock') =>
    run(cents === null ? { ...fail('price_not_found'), result: { ok: false, error: 'price_not_found', extractor: 'x', store: 'x', product: { stock }, sources: {}, version: '1' } } : ok({ priceCents: cents, stock }));
  return { repo, id, sent, alerter, run, price, setDown: (d: boolean) => { down = d; } };
}
const kinds = (a: Alert[]) => a.map((x) => `${x.kind}/${x.priority}`);

describe('price drop alerts', () => {
  test('first server check is the baseline: never an alert, even below the extension price', async () => {
    const t = tracked({ seen: { priceCents: 30000, stock: 'in_stock' } });
    expect(await t.price(15000)).toEqual([]);
    expect(t.repo.item(t.id)!.alert_ref_cents).toBe(15000);
  });

  test('small drop → normal alert with old, new, % and store; click opens the product', async () => {
    const t = tracked();
    await t.price(20000);
    const [a] = await t.price(19000);
    expect(a).toMatchObject({ kind: 'drop', priority: 'default', title: 'Price drop: Google TV Streamer 4K', url: 'https://www.jbhifi.com.au/products/thing', tags: ['chart_with_downwards_trend'] });
    expect(a!.message).toBe('$200 → $190 (−5%) at JB Hi-Fi');
  });

  test('drop at or over the threshold → one high-priority alert with a tag', async () => {
    const t = tracked();
    await t.price(20000);
    const r = await t.price(18000); // exactly 10%
    expect(kinds(r)).toEqual(['big_drop/high']);
    expect(r[0]!.tags).toEqual(['money_with_wings']);
    expect(r[0]!.title).toBe('Big price drop: Google TV Streamer 4K');
  });

  test('a run of small drops triggers the big alert once the total passes the threshold', async () => {
    const t = tracked();
    await t.price(10000);
    expect(kinds(await t.price(9400))).toEqual(['drop/default']); // −6%
    const r = await t.price(8900); // −5.3% vs last, −11% vs 100
    expect(kinds(r)).toEqual(['big_drop/high']);
    expect(r[0]!.message).toBe('$94 → $89 (−5.3%) at JB Hi-Fi\nDown 11% from $100');
    expect(kinds(await t.price(8500))).toEqual(['drop/default']); // −4.5% from the new reference
  });

  test('a price rise moves the reference up', async () => {
    const t = tracked();
    await t.price(10000);
    await t.price(12000);
    expect(t.repo.item(t.id)!.alert_ref_cents).toBe(12000);
    expect(kinds(await t.price(10800))).toEqual(['big_drop/high']); // −10% from 120
  });

  test('"alert on any drop" off: small drops are silent but still count toward the big one', async () => {
    const t = tracked({ alertAnyDrop: false });
    await t.price(10000);
    expect(await t.price(9500)).toEqual([]);
    expect(kinds(await t.price(9000))).toEqual(['big_drop/high']);
  });

  test('per-item threshold', async () => {
    const t = tracked({ dropThresholdPct: 30 });
    await t.price(10000);
    expect(kinds(await t.price(8000))).toEqual(['drop/default']);
    expect(kinds(await t.price(6900))).toEqual(['big_drop/high']);
  });

  test('no duplicates: same price again, A→B→A→B alerts each real change once', async () => {
    const t = tracked();
    await t.price(10000);
    expect(kinds(await t.price(9500))).toEqual(['drop/default']);
    expect(await t.price(9500)).toEqual([]); // unchanged
    expect(await t.price(10000)).toEqual([]); // rise
    expect(kinds(await t.price(9500))).toEqual(['drop/default']); // a new drop, new history row
    expect(t.sent).toHaveLength(2);
  });

  test('the same check event handled twice (e.g. retry after a crash) sends once', async () => {
    const t = tracked();
    await t.price(10000);
    const t2 = new Date(Date.UTC(2026, 11, 2));
    const ev = recordCheck(t.repo, cfg, t.id, ok({ priceCents: 9000 }), 'schedule', t2, t2)!;
    expect(await t.alerter.onCheck(ev)).toHaveLength(1);
    expect(await t.alerter.onCheck(ev)).toHaveLength(0);
    expect(t.sent).toHaveLength(1);
  });
});

describe('stock alerts', () => {
  test('out of stock → back in stock alerts once, with the price', async () => {
    const t = tracked();
    await t.price(10000);
    expect(await t.price(null, 'out_of_stock')).toEqual([]);
    const r = await t.price(10000);
    expect(kinds(r)).toEqual(['back_in_stock/default']);
    expect(r[0]).toMatchObject({ title: 'Back in stock: Google TV Streamer 4K', message: 'JB Hi-Fi · $100', tags: ['package'] });
    expect(await t.price(10000)).toEqual([]);
  });

  test('back in stock at a lower price sends both alerts, comparing with the last known price', async () => {
    const t = tracked();
    await t.price(10000);
    await t.price(null, 'out_of_stock');
    const r = await t.price(8000);
    expect(kinds(r)).toEqual(['big_drop/high', 'back_in_stock/default']);
    expect(r[0]!.message).toContain('$100 → $80 (−20%)');
    expect(r[1]!.message).toBe('JB Hi-Fi · $80 (was $100)');
  });

  test('unknown → in stock is not "back in stock"; setting off silences it', async () => {
    const t = tracked();
    await t.price(10000, 'unknown');
    expect(await t.price(10000, 'in_stock')).toEqual([]);
    const off = tracked({ alertBackInStock: false });
    await off.price(10000, 'out_of_stock');
    expect(await off.price(10000, 'in_stock')).toEqual([]);
  });
});

describe('broken extractor alert', () => {
  test('one alert after 3 failed checks in a row, not again until it recovers and breaks again', async () => {
    const t = tracked();
    await t.price(10000);
    expect(await t.run(fail('price_not_found'))).toEqual([]);
    expect(await t.run(fail('price_not_found'))).toEqual([]);
    const r = await t.run(fail('price_not_found'));
    expect(kinds(r)).toEqual(['broken/default']);
    expect(r[0]!.message).toMatch(/3 checks in a row failed \(price_not_found\)/);
    expect(await t.run(fail('blocked'))).toEqual([]);
    expect(t.repo.item(t.id)!.broken_alerted).toBe(1);
    await t.price(10000); // recovers
    for (let i = 0; i < 2; i++) await t.run(fail('timeout'));
    expect(kinds(await t.run(fail('timeout')))).toEqual(['broken/default']);
  });
});

describe('delivery', () => {
  test('failed sends are logged and redelivered later, once', async () => {
    const t = tracked();
    await t.price(10000);
    t.setDown(true);
    expect(await t.price(9000)).toHaveLength(1); // decided and logged
    expect(t.sent).toHaveLength(0);
    expect(t.repo.db.prepare('SELECT delivered, attempts, error FROM alert_log').get()).toEqual({ delivered: 0, attempts: 1, error: 'ntfy HTTP 503' });
    t.setDown(false);
    await t.alerter.redeliver();
    await t.alerter.redeliver();
    expect(t.sent).toHaveLength(1);
    expect(t.repo.db.prepare('SELECT delivered, attempts, error FROM alert_log').get()).toEqual({ delivered: 1, attempts: 2, error: null });
  });
});

test('decideAlerts is pure: no alerts for failed checks other than broken', () => {
  const repo = testRepo();
  const { id } = repo.createItem(newItem());
  const ev = recordCheck(repo, cfg, id, fail('timeout'), 'schedule', new Date(), new Date())!;
  expect(decideAlerts(ev, cfg).alerts).toEqual([]);
});
