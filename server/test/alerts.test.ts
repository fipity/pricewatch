import { windowFor } from '../src/aftersales.ts';
import { describe, expect, test } from 'vitest';
import { Alerter, decideAlerts, type Alert } from '../src/alerts.ts';
import { recordCheck, recordObservation, type CheckEvent } from '../src/record.ts';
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
  test('Amazon with no featured offer, then an offer again: "Buyable again", with the seller', async () => {
    const t = tracked({ url: 'https://www.amazon.com.au/dp/B0DBM2QF8F', store: 'Amazon AU', domain: 'amazon.com.au' });
    await t.run(ok({ priceCents: 15900, seller: 'Amazon AU', marketplace: false, availability: 'In stock' }));
    const none = { ...fail('price_not_found'), result: { ok: false as const, error: 'price_not_found' as const, extractor: 'amazon-au', store: 'Amazon AU', product: { stock: 'out_of_stock' as const, availability: 'No featured offer: see all buying options' }, sources: {}, version: '1' } };
    expect(await t.run(none)).toEqual([]);
    expect(t.repo.item(t.id)).toMatchObject({ seller: null, marketplace: null, availability: 'No featured offer: see all buying options', stock: 'out_of_stock' });
    const r = await t.run(ok({ priceCents: 16900, seller: 'Prismtek', marketplace: true, availability: 'In stock' }));
    expect(r[0]).toMatchObject({ kind: 'back_in_stock', title: 'Buyable again: Google TV Streamer 4K', message: 'Amazon AU has a featured offer again · $169 · sold by Prismtek' });
  });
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

describe('target price alerts', () => {
  const T = 'At your target price: Google TV Streamer 4K';

  test('crossing to or under the target: one high-priority alert, not again while it stays under', async () => {
    const t = tracked({ targetPriceCents: 15000, alertAnyDrop: false });
    await t.price(20000);
    const r = await t.price(15000); // exactly the target counts
    expect(kinds(r)).toEqual(['target/high']);
    expect(r[0]).toMatchObject({ title: T, tags: ['dart'], url: 'https://www.jbhifi.com.au/products/thing' });
    expect(r[0]!.message).toBe('$150 at JB Hi-Fi (your target: $150)\nWas $200 → $150 (−25%)'); // big drops alert even with any-drop off
    expect(await t.price(14000)).toEqual([]); // still under: no repeat
    expect(t.repo.item(t.id)!.target_alerted).toBe(1);
  });

  test('re-arms when the price goes back above the target', async () => {
    const t = tracked({ targetPriceCents: 15000, alertAnyDrop: false });
    await t.price(20000);
    await t.price(14000);
    expect(await t.price(16000)).toEqual([]);
    expect(t.repo.item(t.id)!.target_alerted).toBe(0);
    expect(kinds(await t.price(14500))).toEqual(['target/high']);
  });

  test('the baseline check alerts if it is already under the target', async () => {
    const t = tracked({ targetPriceCents: 15000 });
    const r = await t.price(12000);
    expect(kinds(r)).toEqual(['target/high']);
    expect(await t.price(12000)).toEqual([]);
  });

  test('one notification when a check is both a drop and the target: the drop goes in its message', async () => {
    const t = tracked({ targetPriceCents: 19000 });
    await t.price(20000);
    const r = await t.price(18000); // −10%: would be a big drop on its own
    expect(kinds(r)).toEqual(['target/high']);
    expect(r[0]!.message).toBe('$180 at JB Hi-Fi (your target: $190)\nWas $200 → $180 (−10%)');
    expect(t.repo.item(t.id)!.alert_ref_cents).toBe(18000); // the big-drop reference still moves
  });

  test('out of stock under the target: no alert until it can be bought, then one (with "Back in stock")', async () => {
    const t = tracked({ targetPriceCents: 15000, alertAnyDrop: false });
    await t.price(15500);
    expect(await t.price(14000, 'out_of_stock')).toEqual([]); // −9.7%: under the 10% big-drop threshold
    expect(await t.price(null, 'out_of_stock')).toEqual([]); // hidden price changes nothing
    const r = await t.price(14000, 'in_stock');
    expect(kinds(r)).toEqual(['target/high']);
    expect(r[0]!.message).toBe('$140 at JB Hi-Fi (your target: $150)\nBack in stock');
  });

  test('no target, no target alerts', async () => {
    const t = tracked({ alertAnyDrop: false });
    await t.price(20000);
    expect(kinds(await t.price(100))).toEqual(['big_drop/high']);
  });

  test('setting a target already above the current price alerts at once (after the baseline only)', async () => {
    const t = tracked();
    expect(await t.alerter.onTargetSet(t.id)).toBeNull(); // no target
    t.repo.updateItem(t.id, { target_price_cents: 30000 });
    expect(await t.alerter.onTargetSet(t.id)).toBeNull(); // no server price yet: the baseline decides
    await t.price(20000); // baseline under target → alerted by the check
    expect(t.sent.map((a) => a.kind)).toEqual(['target']);
    t.repo.updateItem(t.id, { target_price_cents: 25000, target_alerted: 0 }); // user changes it
    const a = await t.alerter.onTargetSet(t.id);
    expect(a).toMatchObject({ kind: 'target', priority: 'high', message: '$200 at JB Hi-Fi (your target: $250)' });
    expect(t.sent.map((x) => x.kind)).toEqual(['target', 'target']);
    expect(await t.alerter.onTargetSet(t.id)).toBeNull(); // already alerted
    expect(await t.price(20000)).toEqual([]);
  });

  test('setting a target while out of stock waits for stock', async () => {
    const t = tracked();
    await t.price(20000);
    await t.price(20000, 'out_of_stock');
    t.repo.updateItem(t.id, { target_price_cents: 25000, target_alerted: 0 });
    expect(await t.alerter.onTargetSet(t.id)).toBeNull();
    expect(kinds(await t.price(20000, 'in_stock'))).toEqual(['target/high']);
  });
});

describe('sale-pattern note in alerts', () => {
  test('drop and target alerts say how low the price is, once a day or more is tracked', async () => {
    const repo = testRepo();
    const sent: Alert[] = [];
    const alerter = new Alerter(repo, cfg, async (a) => { sent.push(a); }, silentLog);
    const { id } = repo.createItem(newItem({ title: 'Google TV Streamer 4K' }));
    const at = (d: number) => new Date(Date.UTC(2026, 11, 1) + d * 86_400_000);
    const run = (d: number, cents: number) => alerter.onCheck(recordCheck(repo, cfg, id, ok({ priceCents: cents }), 'schedule', at(d), at(d))!);
    await run(0, 20000);
    expect((await run(5, 19000))[0]!.message).toBe('$200 → $190 (−5%) at JB Hi-Fi\nLowest since tracking began (5 days)');
    await run(6, 20000);
    repo.updateItem(id, { target_price_cents: 18500 });
    const [t] = await run(8, 18000);
    expect(t!.kind).toBe('target');
    expect(t!.message).toBe('$180 at JB Hi-Fi (your target: $185)\nWas $200 → $180 (−10%)\nLowest since tracking began (8 days)');
    expect((await run(9, 19500))).toEqual([]); // a rise: no alert, no note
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

describe('down since you bought it', () => {
  // tracked() checks at 2026-12-01 01:00Z, 02:00Z… (Sydney: 1 Dec, noon onwards).
  const buy = (t: ReturnType<typeof tracked>, cents: number, on = '2026-12-01') =>
    t.repo.addPurchase(t.id, cents, on, JSON.stringify(windowFor(t.repo.item(t.id)!, on)));

  test('JB Hi-Fi: one high-priority alert that takes over the drop alert; again only at a new low', async () => {
    const t = tracked();
    await t.price(41800);
    const p = buy(t, 41800);
    const r = await t.price(37900);
    expect(kinds(r)).toEqual(['bought_drop/high']);
    expect(r[0]).toMatchObject({ title: 'Down $39 since you bought it: Google TV Streamer 4K', tags: ['moneybag'] });
    expect(r[0]!.message).toBe('$379 at JB Hi-Fi now; you paid $418 on 1 Dec (down $39).\nJB Hi-Fi takes change-of-mind returns for 30 days (until 31 Dec): Unused and unopened, packaging in good condition; Proof of purchase.');
    expect(t.repo.purchase(p.id)!.alerted_cents).toBe(37900);
    await t.price(40000);
    expect(kinds(await t.price(38500))).toEqual(['drop/default']); // under what was paid, not under the last alert: just the ordinary drop
    expect(kinds(await t.price(36900))).toEqual(['bought_drop/high']);
  });

  test('a reading while browsing, right after an ordinary drop alert at that price: the purchase alert still goes out', async () => {
    const t = tracked();
    await t.price(41800);
    expect(kinds(await t.price(37900))).toEqual(['drop/default']);
    const p = buy(t, 41800);
    const ev = recordObservation(t.repo, t.id, { priceCents: 37800, wasPriceCents: null, stock: 'in_stock' }, new Date(Date.UTC(2026, 11, 1, 9)));
    const r = await t.alerter.onCheck(ev as CheckEvent);
    expect(kinds(r)).toEqual(['bought_drop/high']);
    expect(t.repo.purchase(p.id)!.alerted_cents).toBe(37800);
  });

  test('not while out of stock; "Back in stock" rides along when it returns cheaper', async () => {
    const t = tracked();
    await t.price(41800);
    buy(t, 41800);
    expect(kinds(await t.price(null, 'out_of_stock'))).toEqual([]);
    const r = await t.price(37900);
    expect(kinds(r)).toEqual(['bought_drop/high']);
    expect(r[0]!.message.split('\n').at(-1)).toBe('Back in stock.');
  });

  test('a store with no change-of-mind returns: only the ordinary drop alert; Scorptec: default priority, says why', async () => {
    const cc = tracked({ url: 'https://www.centrecom.com.au/thing', store: 'Centre Com', domain: 'centrecom.com.au' });
    await cc.price(41800); buy(cc, 41800);
    expect(kinds(await cc.price(30000))).toEqual(['big_drop/high']);
    const sc = tracked({ url: 'https://www.scorptec.com.au/product/thing', store: 'Scorptec', domain: 'scorptec.com.au' });
    await sc.price(41800); buy(sc, 41800);
    const r = await sc.price(37900);
    expect(kinds(r)).toEqual(['bought_drop/default']);
    expect(r[0]!.message).toContain('Scorptec refunds the lesser of what you paid and today’s price');
  });

  test('after the watch ends (bought 40 days earlier at JB): no purchase alert', async () => {
    const t = tracked();
    await t.price(41800);
    buy(t, 41800, '2026-10-20');
    expect(kinds(await t.price(37900))).not.toContain('bought_drop/high');
  });
});
