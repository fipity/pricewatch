import { describe, expect, test } from 'vitest';
import { CHAINS, STORES, cookiesFor, getChoices, homeStoreFor, homeStoreHook, setChoice } from '../src/homestores.ts';
import { Alerter, type Alert } from '../src/alerts.ts';
import { recordCheck } from '../src/record.ts';
import { newItem, ok, silentLog, testConfig, testRepo } from './helpers.ts';

const cfg = testConfig({ RETRY_DELAYS_SECONDS: '' });

describe('home stores', () => {
  test('every chain has a store list, each store with a state', () => {
    for (const c of CHAINS) {
      expect(STORES[c.id].length, c.id).toBeGreaterThan(100);
      expect(STORES[c.id].every((s) => s.id && s.name && /^\d{4}$/.test(s.postcode) && s.state)).toBe(true);
    }
    expect(STORES.officeworks.find((s) => s.id === 'W253')).toMatchObject({ postcode: '2000', state: 'NSW' });
  });

  test('the cookies each chain’s own picker sets, with the store’s postcode (never yours), only for chosen chains', () => {
    expect(cookiesFor({})).toEqual([]);
    const c = cookiesFor({ repco: 'AU_007', officeworks: 'W253', bcf: '1027' });
    const by = (name: string) => c.find((x) => x.name === name);
    expect(by('repco-au-myStore')).toEqual({ name: 'repco-au-myStore', value: 'AU_007', url: 'https://www.repco.com.au' });
    expect([by('OW_STORE_NAME')?.value, by('OW_STORE_POSTCODE')?.value, by('OW_DELIVER_POSTCODE')?.value]).toEqual(['W253', '2000', '2000']);
    expect(by('preferredStore_bcf-au')).toEqual({ name: 'preferredStore_bcf-au', value: '1027', url: 'https://www.bcf.com.au' });
    expect(c.filter((x) => x.name === 'isGeoLocationCookie').map((x) => x.url)).toEqual(['https://www.bcf.com.au']);
    expect(c.some((x) => /rebel|supercheap/.test(x.url))).toBe(false);
    expect(cookiesFor({ repco: 'AU_nope' })).toEqual([]);
  });

  test('choose, clear, refuse a store the chain doesn’t have; the browser hook sets the cookies', async () => {
    const repo = testRepo();
    expect(() => setChoice(repo.db, 'rebel', 'P999999')).toThrow();
    setChoice(repo.db, 'rebel', 'P006');
    expect(getChoices(repo.db)).toEqual({ rebel: 'P006' });
    expect(homeStoreFor(repo.db, 'rebelsport.com.au')).toMatchObject({ chain: 'rebel', id: 'P006' });
    expect(homeStoreFor(repo.db, 'bcf.com.au')).toBeUndefined();
    const added: unknown[] = [];
    await homeStoreHook(repo.db)({ addCookies: async (c: unknown[]) => { added.push(...c); } } as never);
    expect(added).toHaveLength(3);
    setChoice(repo.db, 'rebel', null);
    expect(getChoices(repo.db)).toEqual({});
  });

  test('store stock is kept only where you chose a store, with the store it was read for; alerts never name it', async () => {
    const repo = testRepo();
    const sent: Alert[] = [];
    const alerter = new Alerter(repo, cfg, async (a) => { sent.push(a); }, silentLog);
    const item = repo.createItem(newItem({ url: 'https://www.rebelsport.com.au/p/x-1.html', store: 'Rebel', domain: 'rebelsport.com.au' }));
    const t = (h: number) => new Date(Date.UTC(2026, 11, 7, h));
    recordCheck(repo, cfg, item.id, ok({ priceCents: 10000, storeStock: { stock: 'in_stock' } }), 'schedule', t(0), t(0));
    expect(repo.item(item.id)!.store_stock).toBeNull(); // the site's guessed store: not yours

    setChoice(repo.db, 'rebel', 'P006');
    const ev = recordCheck(repo, cfg, item.id, ok({ priceCents: 8000, storeStock: { stock: 'in_stock', note: 'Low stock' } }), 'schedule', t(6), t(6))!;
    expect(JSON.parse(repo.item(item.id)!.store_stock!)).toEqual({ id: 'P006', stock: 'in_stock', note: 'Low stock' });
    await alerter.onCheck(ev);
    expect(sent.length).toBeGreaterThan(0);
    const name = STORES.rebel.find((s) => s.id === 'P006')!.name;
    for (const a of sent) expect(`${a.title} ${a.message}`).not.toContain(name);
  });
});
