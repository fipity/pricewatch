import { describe, expect, test } from 'vitest';
import { canRecover, purchaseDropLines, windowFor, windowLine, windowShort, type PurchaseWindow } from '../src/aftersales.ts';
import type { ItemRow } from '../src/repo.ts';

const at = (domain: string, store: string, over: Partial<ItemRow> = {}) =>
  ({ domain, store, brand: null, title: 'Thing', marketplace: null, seller: null, ships_from: null, ...over }) as ItemRow;
const OW = at('officeworks.com.au', 'Officeworks');

describe('the window a purchase gets', () => {
  test('Officeworks: 3 Dec + 30 days = until 2 Jan, with its conditions', () => {
    const w = windowFor(OW, '2026-12-03');
    expect([w.kind, w.until, w.watchUntil, w.days]).toEqual(['days', '2027-01-02', '2027-01-02', 30]);
    expect(windowLine(w, '2026-12-06')).toBe('Officeworks takes change-of-mind returns for 30 days (until 2 Jan): In store only; Unused, as sold, in its original packaging; Receipt or online tax invoice; Photo ID for items over $50');
    expect(windowShort(w, '2026-12-06')).toBe('returns until 2 Jan');
    expect(windowShort(w, '2027-01-03')).toBe('returns ended 2 Jan');
    expect([canRecover(w, '2027-01-02'), canRecover(w, '2027-01-03')]).toEqual([true, false]);
  });

  test('BCF and Supercheap: 60 days for purchases to 26 Dec 2026, 30 from the 27th', () => {
    for (const [d, s] of [['bcf.com.au', 'BCF'], ['supercheapauto.com.au', 'Supercheap Auto']] as const) {
      expect(windowFor(at(d, s), '2026-12-26')).toMatchObject({ until: '2027-02-24', extension: 'Christmas' });
      expect(windowFor(at(d, s), '2026-12-27')).toMatchObject({ until: '2027-01-26', extension: null });
    }
  });

  test('Rebel: 60 days to 31 Dec 2026; Amazon: holiday purchases until 31 Jan 2027, not in 2027', () => {
    expect(windowFor(at('rebelsport.com.au', 'Rebel'), '2026-12-31').until).toBe('2027-03-01');
    expect(windowFor(at('rebelsport.com.au', 'Rebel'), '2027-01-01').until).toBe('2027-01-31');
    const amazon = at('amazon.com.au', 'Amazon AU', { seller: 'Amazon AU', marketplace: 0 });
    expect(windowFor(amazon, '2026-11-02')).toMatchObject({ until: '2027-01-31', extension: 'holiday season', fromDelivery: true });
    expect(windowFor(amazon, '2027-11-02')).toMatchObject({ until: '2027-12-02', extension: null });
  });

  test('Myer’s Christmas rule is every year: November 2027 runs to 31 Jan 2028', () => {
    expect(windowFor(at('myer.com.au', 'Myer'), '2027-11-20')).toMatchObject({ until: '2028-01-31', extension: 'Christmas' });
    expect(windowFor(at('myer.com.au', 'Myer'), '2027-10-20')).toMatchObject({ until: '2027-11-19', extension: null });
  });

  test('Amazon: Apple-branded 14 days; a seller who ships it themselves has their own policy; ships from Amazon is Amazon’s', () => {
    expect(windowFor(at('amazon.com.au', 'Amazon AU', { brand: 'Apple', title: 'Apple AirPods Pro 3' }), '2026-12-03')).toMatchObject({ until: '2026-12-17', extension: null });
    const seller = windowFor(at('amazon.com.au', 'Amazon AU', { marketplace: 1, seller: 'Prismtek' }), '2026-12-03');
    expect([seller.kind, seller.watchUntil]).toEqual(['seller', '2027-01-02']);
    expect(windowLine(seller, '2026-12-06')).toBe('Sold by Prismtek: the seller’s own returns policy applies (pricewatch hasn’t read it)');
    expect(windowFor(at('amazon.com.au', 'Amazon AU', { marketplace: 1, seller: 'LISEN Space', ships_from: 'Amazon' }), '2026-12-03').kind).toBe('days');
  });

  test('no limit (Bunnings), none (Centre Com), not found (PLE, unknown stores), Bunnings Marketplace', () => {
    expect(windowFor(at('bunnings.com.au', 'Bunnings'), '2026-12-03')).toMatchObject({ kind: 'no_limit', until: null, watchUntil: '2027-03-03' });
    expect(windowFor(at('bunnings.com.au', 'Bunnings', { marketplace: 1 }), '2026-12-03').kind).toBe('seller');
    expect(windowFor(at('centrecom.com.au', 'Centre Com'), '2026-12-03')).toMatchObject({ kind: 'none', watchUntil: null });
    expect(windowFor(at('ple.com.au', 'PLE'), '2026-12-03')).toMatchObject({ kind: 'not_found', watchUntil: '2027-01-02' });
    expect(windowFor(at('example.com', 'Example'), '2026-12-03')).toMatchObject({ kind: 'not_found', source: null });
  });

  test('Scorptec refunds the lesser price: no recovery, and it says so', () => {
    const w = windowFor(at('scorptec.com.au', 'Scorptec'), '2026-12-03');
    expect(canRecover(w, '2026-12-06')).toBe(false);
    expect(windowLine(w, '2026-12-06')).toBe('Scorptec refunds the lesser of what you paid and today’s price, so a return won’t get the drop back');
  });
});

describe('the alert lines', () => {
  const tgg = windowFor(at('thegoodguys.com.au', 'The Good Guys'), '2026-12-03');
  const drop = (w: PurchaseWindow, elsewhere: { store: string; priceCents: number }[] = []) =>
    purchaseDropLines({ item: { id: 1, title: 'Thing', store: w.store, url: 'x', seller: null }, paidCents: 41800, boughtOn: '2026-12-03', nowCents: 37900, window: w, today: '2026-12-06', elsewhere });
  test('Officeworks: what happened, then the return', () => {
    expect(drop(windowFor(OW, '2026-12-03'))).toEqual([
      '$379 at Officeworks now; you paid $418 on 3 Dec (down $39).',
      'Officeworks takes change-of-mind returns for 30 days (until 2 Jan): In store only; Unused, as sold, in its original packaging; Receipt or online tax invoice; Photo ID for items over $50.',
    ]);
  });
  test('The Good Guys: the Gold Service Extras guarantee, with a cheaper store', () => {
    const lines = drop(tgg, [{ store: 'JB Hi-Fi', priceCents: 36900 }]);
    expect(lines[2]).toBe('If you bought Gold Service Extras with it: The Good Guys gives 120% of the difference as store credit when the price drops there or at an approved competitor within 30 days (until 2 Jan), about $46.80 for its own drop. JB Hi-Fi has it for $369: if it’s on the approved list, about $58.80. Online claim form at thegoodguys.com.au/30-day-price-guarantee, with the lower price’s URL and date.');
  });
  test('Amazon: the seller changed since you bought', () => {
    const w = windowFor(at('amazon.com.au', 'Amazon AU', { seller: 'Amazon AU', marketplace: 0 }), '2026-12-03');
    const lines = purchaseDropLines({ item: { id: 1, title: 'Thing', store: 'Amazon AU', url: 'x', seller: 'Prismtek' }, paidCents: 41800, boughtOn: '2026-12-03', nowCents: 37900, window: w, today: '2026-12-06', elsewhere: [] });
    expect(lines.at(-1)).toBe('Sold by Prismtek now (you bought from Amazon AU).');
  });
});
