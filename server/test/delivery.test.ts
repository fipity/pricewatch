import { describe, expect, test } from 'vitest';
import { extractors } from '@pricewatch/shared';
import { DELIVERY, deliveryFor, deliveryRule } from '../src/delivery.ts';
import { POLICIES } from '../src/pricematch.ts';

describe('delivery table', () => {
  test('every store pricewatch reads has a dated entry with a page or a note saying where it came from', () => {
    for (const p of POLICIES.filter((p) => extractors.some((e) => { try { return e.matches(new URL(`https://www.${p.domain}${p.domain === 'ikea.com' ? '/au/en/x' : p.domain === 'spotlightstores.com' ? '/en-au/x' : '/x'}`)); } catch { return false; } }))) {
      const r = deliveryRule(p.domain);
      expect(r, p.domain).toBeDefined();
      expect(r!.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(r!.source ?? r!.note, p.domain).toBeTruthy();
    }
    expect(new Set(DELIVERY.map((r) => r.domain)).size).toBe(DELIVERY.length);
  });

  test('thresholds: “over” and “or more” at the boundary; a fee that isn’t published gives no total', () => {
    expect(deliveryFor('www.myer.com.au', 9900)).toMatchObject({ feeCents: 0, totalCents: 9900, text: 'Free delivery (free on orders of $99 or more)' });
    expect(deliveryFor('myer.com.au', 9899)).toMatchObject({ feeCents: 995, totalCents: 10894, text: '+$9.95 delivery (free on orders of $99 or more)' });
    expect(deliveryFor('davidjones.com', 10000)).toMatchObject({ feeCents: 995, text: '+$9.95 delivery (free on orders over $100)' });
    expect(deliveryFor('davidjones.com', 10001)!.feeCents).toBe(0);
    expect(deliveryFor('officeworks.com.au', 2100)).toMatchObject({ feeCents: 795, totalCents: 2895, text: '+$7.95 delivery (metro; free on orders over $65)' });
    expect(deliveryFor('bcf.com.au', 5000)).toMatchObject({ feeCents: null, totalCents: null, text: 'Delivery fee not published (free on orders over $120)' });
    expect(deliveryFor('bcf.com.au', 15000)).toMatchObject({ feeCents: 0, totalCents: 15000 });
  });

  test('free, included, flat; “from”, checkout and unknown never make a total; member offers aren’t applied', () => {
    expect(deliveryFor('appliancesonline.com.au', 99900)).toMatchObject({ feeCents: 0, text: 'Free delivery' });
    expect(deliveryFor('costco.com.au', 50000)).toMatchObject({ feeCents: 0, totalCents: 50000, text: 'Price includes delivery' });
    expect(deliveryFor('teds.com.au', 60000)).toMatchObject({ feeCents: 995, text: '+$9.95 delivery' }); // ClubTED's free over $500 isn't applied
    expect(deliveryFor('priceline.com.au', 7000)!.feeCents).toBe(995); // Pulse's free over $60 isn't applied
    expect(deliveryFor('ikea.com', 20000)).toMatchObject({ feeCents: null, totalCents: null, text: 'Delivery from $9.99' });
    expect(deliveryFor('jbhifi.com.au', 20000)).toMatchObject({ feeCents: null, text: 'Delivery worked out at checkout' });
    expect(deliveryFor('scorptec.com.au', 20000)).toMatchObject({ feeCents: null, text: 'Delivery not known' });
    expect(deliveryFor('au.tommy.com', 5000)).toBeNull();
    expect(deliveryFor('myer.com.au', null)).toMatchObject({ feeCents: 995, totalCents: null });
  });
});
