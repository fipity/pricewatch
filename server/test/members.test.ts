import { describe, expect, test } from 'vitest';
import { getMemberships, setMemberships } from '../src/members.ts';
import { recordCheck, recordObservation } from '../src/record.ts';
import { Alerter, type Alert } from '../src/alerts.ts';
import { deliveryFor } from '../src/delivery.ts';
import { hintsFor } from '../src/pricematch.ts';
import { newItem, ok, silentLog, testConfig, testRepo } from './helpers.ts';

const cfg = testConfig({ RETRY_DELAYS_SECONDS: '' });
const t = (h: number) => new Date(Date.UTC(2026, 11, 7, h));
const kathmandu = { url: 'https://www.kathmandu.com.au/products/jacket', store: 'Kathmandu', domain: 'kathmandu.com.au', title: 'Jacket' };

describe('member prices', () => {
  test('joining makes the member price yours (listing and history); leaving restores the same; neither is an alert', async () => {
    const repo = testRepo();
    const sent: Alert[] = [];
    const alerter = new Alerter(repo, cfg, async (a) => { sent.push(a); }, silentLog);
    const { id } = repo.createItem(newItem(kathmandu), t(0));
    await alerter.onCheck(recordCheck(repo, cfg, id, ok({ priceCents: 19998, memberPriceCents: 13998 }), 'schedule', t(0), t(0))!);
    expect(repo.item(id)).toMatchObject({ price_cents: 19998, public_price_cents: 19998, member_price_cents: 13998, member_applied: 0 });
    const history = () => repo.history(id).map((h) => h.price_cents);
    expect(history()).toEqual([19998]);

    setMemberships(repo.db, ['kathmandu', 'nonsense']);
    expect([...getMemberships(repo.db)]).toEqual(['kathmandu']);
    expect(repo.item(id)).toMatchObject({ price_cents: 13998, member_applied: 1 });
    expect(history()).toEqual([13998]);
    // The next check at the same prices is no drop.
    await alerter.onCheck(recordCheck(repo, cfg, id, ok({ priceCents: 19998, memberPriceCents: 13998 }), 'schedule', t(6), t(6))!);
    expect(sent).toEqual([]);
    // A real member-price drop says so.
    await alerter.onCheck(recordCheck(repo, cfg, id, ok({ priceCents: 19998, memberPriceCents: 9998 }), 'schedule', t(12), t(12))!);
    expect(sent.map((a) => a.message.split('\n')[0])).toEqual(['$139.98 → $99.98 (−29%) at Kathmandu (member price)']);

    setMemberships(repo.db, []);
    expect(repo.item(id)).toMatchObject({ price_cents: 19998, member_applied: 0 });
    expect(history()).toEqual([19998, 19998]);
  });

  test('a visit from an extension older than 0.14 (no member price sent) leaves your member price alone', () => {
    const repo = testRepo();
    setMemberships(repo.db, ['kathmandu']);
    const { id } = repo.createItem(newItem(kathmandu), t(0));
    recordCheck(repo, cfg, id, ok({ priceCents: 19998, memberPriceCents: 13998 }), 'schedule', t(0), t(0));
    const seen = (h: number, o: object) => recordObservation(repo, id, { priceCents: 19998, wasPriceCents: null, stock: 'in_stock', ...o }, t(h));
    seen(2, {});
    expect(repo.item(id)!.price_cents).toBe(13998);
    expect(repo.history(id)).toHaveLength(1);
    seen(4, { memberPriceCents: 12998 });
    expect(repo.item(id)).toMatchObject({ price_cents: 12998, member_price_cents: 12998, public_price_cents: 19998 });
  });

  test('price-match hints compare public prices, and are dropped when your member price already beats them', () => {
    const repo = testRepo();
    const ana = repo.createItem(newItem({ url: 'https://www.anacondastores.com/en-au/p/tent', store: 'Anaconda', domain: 'anacondastores.com', title: 'Tent', gtin: '9313139346750' }), t(0));
    const bcf = repo.createItem(newItem({ url: 'https://www.bcf.com.au/p/tent/1.html', store: 'BCF', domain: 'bcf.com.au', title: 'Tent', gtin: '9313139346750', groupId: ana.group_id }), t(0));
    recordCheck(repo, cfg, ana.id, ok({ priceCents: 159900, memberPriceCents: 89900 }), 'schedule', t(0), t(0));
    recordCheck(repo, cfg, bcf.id, ok({ priceCents: 150000 }), 'schedule', t(0), t(0));
    const hints = () => hintsFor(repo.itemsInGroup(ana.group_id), t(1));
    expect(hints()).toMatchObject([{ matcherItemId: ana.id, matcherPriceCents: 159900, competitorPriceCents: 150000, resultCents: 135000 }]);
    setMemberships(repo.db, ['anaconda']);
    expect(hints()).toEqual([]); // $899 as a member beats "10% under $1,500"
  });

  test('member delivery: Pulse Rewards is free over $60, only for members', () => {
    expect(deliveryFor('priceline.com.au', 7000)!.feeCents).toBe(995);
    expect(deliveryFor('priceline.com.au', 7000, new Set(['priceline']))).toMatchObject({ feeCents: 0, text: 'Free delivery (Pulse Rewards)' });
    expect(deliveryFor('priceline.com.au', 6000, new Set(['priceline']))!.feeCents).toBe(995);
    expect(deliveryFor('kathmandu.com.au', 5000, new Set(['kathmandu']))!.feeCents).toBeNull(); // its two claims disagree: not applied
  });
});
