import { describe, expect, test } from 'vitest';
import { contentsSize, parseSize, unitBase, unitCents } from '../src/units.ts';

describe('parseSize', () => {
  test.each([
    ['Advance High Protein Chicken Adult Dog Food 13kg', 'weight', 13000, '13 kg'],
    ['La Roche Posay Anthelios Invisible Fluid SPF 50+ 50ml', 'volume', 50, '50 mL'],
    ['Cancer Council SPF 50+ Everyday Value 1 Litre', 'volume', 1000, '1 L'],
    ['Penrite HPR 5 Full Synthetic 5W-40 Engine Oil 5L - HPR05005', 'volume', 5000, '5 L'],
    ['Wet Dog Food Chicken with Rice 12x405g Cans', 'weight', 4860, '12 × 405 g'],
    ['Lamb Casserole Adult Dog Food 100g x 48', 'weight', 4800, '48 × 100 g'],
    ['Adult Large Breed Dry Dog Food Turkey with Rice 15kg x 2', 'weight', 30000, '2 × 15 kg'],
    ['Tuna Chunks 220g 6 Pack', 'weight', 1320, '6 × 220 g'],
    ['Swisse Ultiboost Vitamin D 60 Tablets', 'count', 60, '60 pack'],
    ['Flea Treatment for Medium Dogs 10-25kg 6 Pack', 'count', 6, '6 pack'], // the dog's weight isn't contents
    ['Mozzarella 2.5 kg', 'weight', 2500, '2.5 kg'],
  ])('%s', (title, kind, amount, text) => expect(parseSize(title)).toEqual({ kind, amount, text }));
  test.each([
    'Samsung 990 Pro 1TB PCIe 4.0 M.2 2280 NVMe SSD', 'LISEN 240W USB C Cable 2M', 'Sony 65in TV', 'Makita 18V 5Ah Battery',
    'Chew Toy for Dogs up to 10kg', 'Club Hammer 4lb 1.8kg 2kg', 'Penrite 5W-30', 'Banana Boat SPF 50+',
  ])('none: %s', (title) => expect(parseSize(title)).toBeNull());
});

describe('contentsSize: only stores whose titles name contents', () => {
  test.each([
    ['davidjones.com', 'BKE735BSS Soft Top Luxe 1.7L Kettle Stainless Steel'],
    ['thegoodguys.com.au', 'Philips 3000 Series XXL 7.2 Litre Air Fryer Black'],
    ['appliancesonline.com.au', 'Haier 300 Series 8kg Front Load Washing Machine'],
    ['supercheapauto.com.au', 'SCA Club Hammer 1.8kg'],
    ['supercheapauto.com.au', 'SCA Jerry Can 20L'],
    ['petbarn.com.au', 'Stainless Steel Dog Bowl 1.5L'],
    ['amazon.com.au', 'Fourmor 5G Android TV Box'],
    ['scorptec.com.au', 'Ubiquiti USW Flex Mini Pack of 3'],
  ])('none at %s: %s', (domain, title) => expect(contentsSize(domain, title)).toBeNull());
  test('yes', () => {
    expect(contentsSize('www.petbarn.com.au', 'Big Dog Barf Kangaroo Dog Food 3kg')!.amount).toBe(3000);
    expect(contentsSize('repco.com.au', 'Penrite HPR 5 Engine Oil 5L')!.amount).toBe(5000);
    expect(contentsSize('www.chemistwarehouse.com.au', 'Cancer Council SPF 50+ Ultra 110ml Tube')!.amount).toBe(110);
  });
});

test('one base per comparison: per kg once any is 1 kg or more, else per 100 g', () => {
  expect(unitBase('weight', [400, 3000])).toEqual({ per: 'kg', amount: 1000 });
  expect(unitBase('volume', [50, 110])).toEqual({ per: '100 mL', amount: 100 });
  expect(unitBase('count', [60])).toEqual({ per: 'each', amount: 1 });
  expect(unitCents(3549, { kind: 'weight', amount: 3000, text: '3 kg' }, { amount: 100 })).toBe(118); // Petbarn prints $1.18/100g
});
