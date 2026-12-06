import { describe, expect, test } from 'vitest';
import { extractFixture, loadFixture } from './helpers.ts';
import { fromHeuristics } from '../src/generic/heuristics.ts';
import { extract } from '../src/extract.ts';
import { extractors } from '../src/registry.ts';

// Saved, trimmed pages from each store (see tools/capture-fixture.mjs).
// Expected values were read off the live pages when they were captured.
const cases = [
  { fixture: 'amazon-instock', extractor: 'amazon-au', store: 'Amazon AU', title: /^LISEN 2 Pack 240W USB C/, price: 1599, was: 1999, stock: 'in_stock', sku: 'B0DPKLYCLK' },
  { fixture: 'amazon-sale', extractor: 'amazon-au', store: 'Amazon AU', title: /^BlueAnt X2i/, price: 4900, was: 14900, stock: 'in_stock', sku: 'B0BN28MBJ1', mpn: 'X2i', brand: 'BlueAnt' },
  { fixture: 'amazon-by-amazon', extractor: 'amazon-au', store: 'Amazon AU', title: /^Amazon Kindle Paperwhite \(16 GB\)/, price: 24900, was: 36900, stock: 'in_stock', sku: 'B0CFPL6CFY' },
  { fixture: 'amazon-lowstock-fba', extractor: 'amazon-au', store: 'Amazon AU', title: /^LEGO, Star Wars, Kylo Ren's Shuttle/, price: 3494, was: undefined, stock: 'in_stock', sku: 'B0793LP27M' },
  { fixture: 'amazon-seller-ships', extractor: 'amazon-au', store: 'Amazon AU', title: /^Sony WH1000XM6/, price: 52900, was: undefined, stock: 'in_stock', sku: 'B0F7S442X8' },
  { fixture: 'amazon-temp-oos', extractor: 'amazon-au', store: 'Amazon AU', title: /^Winning Moves Monopoly Central Coast/, price: 5998, was: 7000, stock: 'out_of_stock', sku: 'B0FWBWYBXG' },
  { fixture: 'amazon-lego', extractor: 'amazon-au', store: 'Amazon AU', title: /^LEGO Classic Medium Creative Brick Box/, price: 3895, was: 4999, stock: 'in_stock', sku: 'B00NVDP3ZU', mpn: '10696', brand: 'LEGO' },
  { fixture: 'jbhifi-instock', extractor: 'jbhifi', store: 'JB Hi-Fi', title: /^Google TV Streamer 4K$/, price: 15900, was: 21900, stock: 'in_stock', gtin: '810037291247' },
  { fixture: 'jbhifi-headphones', extractor: 'jbhifi', store: 'JB Hi-Fi', title: /^Sony 1000X THE COLLEXION/, price: 79900, was: undefined, stock: 'in_stock', gtin: '4548736171305' },
  { fixture: 'goodguys-sale', extractor: 'goodguys', store: 'The Good Guys', title: /^Lenovo Legion 34W-2c/, price: 34900, was: 69900, stock: 'in_stock', gtin: '199273914807' },
  { fixture: 'goodguys-airfryer', extractor: 'goodguys', store: 'The Good Guys', title: /^Philips 3000 Series XXL/, price: 14800, was: 19900, stock: 'in_stock', gtin: '8720389034343' },
  { fixture: 'officeworks-instock', extractor: 'officeworks', store: 'Officeworks', title: /^Fellowes LX820/, price: 2100, was: undefined, stock: 'in_stock', gtin: '043859800070' },
  { fixture: 'officeworks-oos', extractor: 'officeworks', store: 'Officeworks', title: /^Lenovo 27" QHD 180Hz/, price: 16900, was: undefined, stock: 'out_of_stock', mpn: '68F3GACBAU' },
  { fixture: 'bunnings-drill', extractor: 'bunnings', store: 'Bunnings', title: /^Ryobi 18V ONE\+ Drill Driver/, price: 9998, was: undefined, stock: 'in_stock', sku: '0715241' },
  { fixture: 'bunnings-bbq', extractor: 'bunnings', store: 'Bunnings', title: /^Jumbuck 4 Burner Delta Flat BBQ$/, price: 19900, was: undefined, stock: 'in_stock', sku: '0577640' },
  // Round 2 stores (captured 2026-12-03).
  { fixture: 'scorptec-switch', extractor: 'scorptec', store: 'Scorptec', title: /^TP-Link Omada ES205GP/, price: 7900, was: undefined, stock: 'in_stock', gtin: '8885020620931', sku: '113322' },
  { fixture: 'scorptec-sale-oos', extractor: 'scorptec', store: 'Scorptec', title: /^Ubiquiti UniFi Flex Mini 5 Port 2\.5Gbe/, price: 9700, was: 10900, stock: 'out_of_stock' },
  { fixture: 'centrecom-monitor', extractor: 'centrecom', store: 'Centre Com', title: /^Samsung ViewFinity S7 S70H/, price: 26900, was: 34900, stock: 'in_stock', gtin: '8806099171797', mpn: 'LS27H700EAEXXY' },
  { fixture: 'mwave-surge', extractor: 'mwave', store: 'Mwave', title: /^Cambium Networks 600SS Surge Suppressor/, price: 6995, was: undefined, stock: 'in_stock', mpn: 'AB86097' },
  { fixture: 'ple-chair', extractor: 'ple', store: 'PLE', title: /^BattleBull Crosshair XL\+ Gaming Chair/, price: 58900, was: undefined, stock: 'in_stock', mpn: 'BB-683148' },
  { fixture: 'umart-hdd', extractor: 'umart', store: 'Umart', title: /^Western Digital 8TB Red Plus/, price: 53900, was: 59900, stock: 'in_stock', mpn: 'WD80EFPX' },
  { fixture: 'appliancesonline-washer', extractor: 'appliancesonline', store: 'Appliances Online', title: /^Haier 300 Series 8kg Front Load/, price: 48500, was: 54900, stock: 'in_stock', gtin: '9415112626115', mpn: 'HWF80ECW1' },
  { fixture: 'myer-perfume', extractor: 'myer', store: 'Myer', title: /^La Favorite$/, price: 26500, was: undefined, stock: 'in_stock', brand: 'Jean Paul Gaultier' },
  { fixture: 'target-fizzer', extractor: 'target', store: 'Target', title: /^OXX Beauty 9 Pack Bath Fizzer/, price: 1000, was: undefined, stock: 'in_stock', sku: '72854143' },
  { fixture: 'costco-tree', extractor: 'costco', store: 'Costco', title: /^Pre-Lit Micro LED Glitter Flocked Cashmere/, price: 39998, was: 59998, stock: 'in_stock' },
  { fixture: 'bcf-combo', extractor: 'bcf', store: 'BCF', title: /^Shimano Sahara Spinning Combo/, price: 19999, was: 25999, stock: 'in_stock', gtin: '9315477506445' },
  { fixture: 'anaconda-tent', extractor: 'anaconda', store: 'Anaconda', title: /^Coleman Northstar Instant Up Skylight/, price: 159900, was: undefined, stock: 'in_stock', gtin: '9313139346750' },
  { fixture: 'rebel-archery', extractor: 'rebel', store: 'Rebel', title: /^Verao Archery Target Set$/, price: 9999, was: undefined, stock: 'in_stock', gtin: '9343762344151' },
  { fixture: 'rebel-sale', extractor: 'rebel', store: 'Rebel', title: /^Garmin Forerunner 965/, price: 59900, was: 99900, stock: 'in_stock', gtin: '753759313890' },
  { fixture: 'supercheap-oil', extractor: 'supercheap', store: 'Supercheap Auto', title: /^Castrol MAGNATEC 10W-40/, price: 5389, was: 7699, stock: 'in_stock', gtin: '9310084035937' },
  // Round 5 stores (captured 2026-12-06).
  { fixture: 'chemistwarehouse-sunscreen', extractor: 'chemistwarehouse', store: 'Chemist Warehouse', title: /^La Roche Posay Anthelios Invisible Fluid SPF 50\+ 50ml$/, price: 3549, was: 4099, stock: 'in_stock', sku: '2693427' },
  { fixture: 'priceline-sale', extractor: 'priceline', store: 'Priceline', title: /^Banana Boat Sport SPF 50\+ 400g$/, price: 1500, was: 3000, stock: 'in_stock', sku: '382221' },
  // A size picker: the page shows 13kg selected; Member Price $119, Non-Member $175.99.
  { fixture: 'petbarn-sizes', extractor: 'petbarn', store: 'Petbarn', title: /^Advance High Protein Chicken Adult Dog Food 13kg$/, price: 17599, was: undefined, stock: 'in_stock', gtin: '9334214150840', sku: '150910' },
  { fixture: 'petbarn-single', extractor: 'petbarn', store: 'Petbarn', title: /^Big Dog Barf Allergy Kangaroo Dog Food 3kg$/, price: 3549, was: undefined, stock: 'in_stock', gtin: '9337940004104' },
  // "Regular: $199.98 | Member: $139.98": the Regular price; the colour is in the title.
  { fixture: 'kathmandu-member', extractor: 'kathmandu', store: 'Kathmandu', title: /^Men's Andulo 2-layer Rain Jacket - Black$/, price: 19998, was: undefined, stock: 'in_stock', brand: 'Kathmandu' },
  // The cart drawer offers this towel for $20 with a $50 spend: not its price.
  { fixture: 'kathmandu-locked', extractor: 'kathmandu', store: 'Kathmandu', title: /^Microfibre Towel Large - Dark Blue$/, price: 4998, was: undefined, stock: 'in_stock' },
  { fixture: 'macpac-jacket', extractor: 'macpac', store: 'Macpac', title: /^Macpac Men’s Overcast Rain Jacket$/, price: 29999, was: undefined, stock: 'in_stock' },
  // Stock needs a chosen store at Repco: unknown, not JSON-LD's blanket InStock.
  { fixture: 'repco-oil', extractor: 'repco', store: 'Repco', title: /^Penrite HPR 5 Full Synthetic 5W-40 Engine Oil 5L - HPR05005$/, price: 9800, was: undefined, stock: 'unknown', gtin: '9316517020556', sku: 'A8801399', mpn: 'HPR05005' },
  { fixture: 'sydneytools-drill', extractor: 'sydneytools', store: 'Sydney Tools', title: /^Makita DHR242Z 18V Li-ion SDS Plus Brushless Rotary Hammer Drill - Skin Only$/, price: 44900, was: undefined, stock: 'in_stock', mpn: 'DHR242Z', brand: 'Makita' },
  // "Full Price $220 | VIP $154": the Full Price. The colour stays in the listing's URL.
  { fixture: 'spotlight-vip', extractor: 'spotlight', store: 'Spotlight', title: /^Brother JV1400 Sewing Machine White & Pink$/, price: 22000, was: undefined, stock: 'in_stock', gtin: '4977766763431' },
  { fixture: 'ikea-billy', extractor: 'ikea', store: 'IKEA', title: /^BILLY Bookcase - white 80x28x202 cm$/, price: 12900, was: undefined, stock: 'in_stock', mpn: '106.165.64', brand: 'IKEA' },
  // "Price is now $169.15, it was $199.00"; the model number starts the name.
  { fixture: 'davidjones-kettle', extractor: 'davidjones', store: 'David Jones', title: /^BKE735BSS Soft Top Luxe 1\.7L Kettle Stainless Steel$/, price: 16915, was: 19900, stock: 'in_stock', mpn: 'BKE735BSS', brand: 'Breville' },
  { fixture: 'msy-ssd', extractor: 'msy', store: 'MSY', title: /^Samsung 990 Pro 2TB PCIe 4\.0 M\.2 2280 NVMe SSD \(MZ-V9P2T0BW\)$/, price: 76900, was: 79900, stock: 'in_stock', mpn: 'MZ-V9P2T0BW', brand: 'Samsung' },
  // $2,869 at the till; the "BONUS $400 Cashback" is claimed from Sony and doesn't lower it.
  { fixture: 'camerahouse-sale', extractor: 'camerahouse', store: 'Camera House', title: /^Sony A7 IV Compact System Camera \(Body Only\)$/, price: 286900, was: 324900, stock: 'in_stock', gtin: '4548736133648', mpn: 'ILCE7M4B' },
  // JSON-LD's "mpn" is Ted's item number (122213): dropped, so it can't contradict Sony's ILCE7M4B.
  { fixture: 'teds-sale', extractor: 'teds', store: "Ted's Cameras", title: /^Sony A7 IV Body Only$/, price: 299995, was: 329995, stock: 'in_stock', gtin: '4548736133648', mpn: undefined },
  { fixture: 'autobarn-sale', extractor: 'autobarn', store: 'Autobarn', title: /^Penrite 5W-30 Full Synthetic Engine Oil 10L$/, price: 12999, was: 17999, stock: 'in_stock', sku: 'OA04724', mpn: 'EDS05010' },
] as const;

describe.each(cases)('$fixture', (c) => {
  const r = extractFixture(c.fixture);
  test('extracts a product', () => {
    expect(r.ok).toBe(true);
    expect(r.extractor).toBe(c.extractor);
    expect(r.store).toBe(c.store);
  });
  test('title, price, was price, stock', () => {
    expect(r.product.title).toMatch(c.title);
    expect(r.product.priceCents).toBe(c.price);
    expect(r.product.wasPriceCents).toBe(c.was);
    expect(r.product.stock).toBe(c.stock);
    expect(r.product.currency).toBe('AUD');
  });
  test('identifiers, image and canonical URL', () => {
    if ('gtin' in c) expect(r.product.gtin).toBe(c.gtin);
    if ('sku' in c) expect(r.product.sku).toBe(c.sku);
    if ('mpn' in c) expect(r.product.mpn).toBe(c.mpn);
    if ('brand' in c) expect(r.product.brand).toBe(c.brand);
    expect(r.product.imageUrl).toMatch(/^https:\/\//);
    // On the store's own site (Autobarn has no www.).
    expect(new URL(r.product.canonicalUrl!).hostname.replace(/^www\./, '')).toMatch(/^[a-z0-9.-]+\.(com\.au|com)$/);
    expect(extractors.find((e) => e.id === c.extractor)!.matches(new URL(r.product.canonicalUrl!))).toBe(true);
    expect(r.product.canonicalUrl).not.toContain('?');
  });
});

describe('stock comes from the main product, not carousels', () => {
  test('Bunnings: stock is read from the main buy button', () => {
    const r = extractFixture('bunnings-drill');
    expect(r.sources.stock).toBe('site');
  });
  test('Bunnings: without the main button, carousel Add to Cart buttons do not count', async () => {
    const { loadFixture } = await import('./helpers.ts');
    const { extract } = await import('../src/index.ts');
    const { doc, url } = loadFixture('bunnings-drill');
    const buttons = [...doc.querySelectorAll('button')].filter((b) => /add to cart/i.test(b.textContent ?? ''));
    expect(buttons.length).toBeGreaterThan(2); // the main one plus carousel ones
    buttons[0]!.textContent = 'Currently unavailable';
    expect(extract(doc, url).product.stock).toBe('out_of_stock');
    buttons[0]!.remove();
    expect(extract(doc, url).product.stock).toBe('unknown');
  });
  test('Bunnings: a Marketplace seller’s item says so; other items are not known', () => {
    const mp = extractFixture('bunnings-marketplace');
    expect(mp.product).toMatchObject({ marketplace: true, priceCents: expect.any(Number) });
    expect(mp.product.title).toMatch(/WH-1000XM6/);
    // Bunnings' own items have no fulfilment card (checked live 2026-12-05): not known.
    expect(extractFixture('bunnings-drill').product.marketplace).toBeUndefined();
    expect(extractFixture('bunnings-bbq').product.marketplace).toBeUndefined();
  });
  test('The Good Guys: uses the add-to-cart-button test id', () => {
    const r = extractFixture('goodguys-sale');
    expect(r.product.stock).toBe('in_stock');
  });
});

describe('not product pages', () => {
  test('Scorptec category listing is not a product (grid "Add to cart" cards fooled the heuristics)', () => {
    const r = extractFixture('scorptec-category');
    expect(r.ok).toBe(false);
    expect(r.error).toBe('not_product');
    expect(r.store).toBe('Scorptec');
    expect(r.product.priceCents).toBeUndefined();
  });
  test('URL gating: listing and bundle URLs are rejected, product URLs pass', async () => {
    const { extractorFor } = await import('../src/index.ts');
    const { Window } = await import('happy-dom');
    const doc = new Window().document as unknown as Document;
    const verdict = (href: string) => extractorFor(new URL(href))?.extract(doc, new URL(href))?.isProduct;
    expect(verdict('https://www.scorptec.com.au/product/networking/switches')).toBe(false);
    expect(verdict('https://www.scorptec.com.au/product/multi-bundle-deals')).toBe(false);
    expect(verdict('https://www.scorptec.com.au/product/networking/switches/113322-es205gp')).toBe(true);
    expect(verdict('https://www.bcf.com.au/c/fishing')).toBeUndefined(); // unsure → generic decides
    expect(verdict('https://www.supercheapauto.com.au/p/castrol-oil/1733.html')).toBe(true);
    expect(verdict('https://www.anacondastores.com/en-au/p/some-tent/BP123')).toBe(true);
    expect(verdict('https://www.costco.com.au/Occasions/Christmas/p/1784931')).toBe(true);
  });
});

describe('stock at your home store (Round 6): captured with a Sydney store from a 2000 search', () => {
  test.each([
    ['repco-store', 'repco', { stock: 'in_stock', note: 'Order today to collect in-store Tomorrow, 07 December' }, 'unknown'],
    ['officeworks-store', 'officeworks', { stock: 'out_of_stock', note: 'Delivered to store: Est Tue 8 Dec' }, undefined],
    ['supercheap-store', 'supercheap', { stock: 'in_stock' }, 'in_stock'],
    ['bcf-store', 'bcf', { stock: 'in_stock' }, 'in_stock'],
    ['rebel-store', 'rebel', { stock: 'in_stock' }, 'in_stock'],
  ] as const)('%s', (fixture, extractor, storeStock, online) => {
    const r = extractFixture(fixture);
    expect(r.extractor).toBe(extractor);
    expect(r.product.storeStock).toEqual(storeStock);
    if (online) expect(r.product.stock).toBe(online); // the online stock is still its own
  });

  test('no store chosen: Repco and Officeworks show no store stock', () => {
    expect(extractFixture('repco-oil').product.storeStock).toBeUndefined();
    expect(extractFixture('officeworks-instock').product.storeStock).toBeUndefined();
  });

  test('the SRG box: low stock, unavailable, and no box at all', () => {
    const page = (products: string) => {
      const { doc, url } = loadFixture('bcf-store');
      doc.querySelector('.your-store')!.closest('[data-products]')!.setAttribute('data-products', products);
      return extract(doc, url).product.storeStock;
    };
    expect(page('{"available":[],"unavailable":[],"lowStock":["400450"]}')).toEqual({ stock: 'in_stock', note: 'Low stock' });
    expect(page('{"available":[],"unavailable":["400450"],"lowStock":[]}')).toEqual({ stock: 'out_of_stock' });
    const { doc, url } = loadFixture('bcf-store');
    doc.querySelector('.your-store')!.remove();
    expect(extract(doc, url).product.storeStock).toBeUndefined();
  });
});

describe('member prices are read beside the regular price, never as it', () => {
  test.each([
    ['kathmandu-member', 19998, 13998], ['kathmandu-locked', 4998, 3498], ['macpac-jacket', 29999, 23999],
    ['anaconda-tent', 159900, 89900], ['spotlight-vip', 22000, 15400], ['rebel-archery', 9999, 7999],
    ['bcf-member', 39999, 29999], ['petbarn-sizes', 17599, 11900],
  ] as const)('%s: %i, member %i', (f, price, member) => {
    const r = extractFixture(f);
    expect([r.product.priceCents, r.product.memberPriceCents]).toEqual([price, member]);
  });

  test('a pair whose regular price isn’t the price read (carousels, other sizes) is no member price', () => {
    expect(extractFixture('petbarn-single').product.memberPriceCents).toBeUndefined(); // the page's pairs are other products'
    expect(extractFixture('rebel-sale').product.memberPriceCents).toBeUndefined();
    const { doc, url } = loadFixture('kathmandu-member');
    for (const p of doc.querySelectorAll('x-price p')) if (p.textContent?.trim() === '$199.98') p.textContent = '$189.98';
    const r = extract(doc, url);
    expect([r.product.priceCents, r.product.memberPriceCents]).toEqual([19998, undefined]);
  });
});

describe('member and club prices are not the tracked price', () => {
  test('Rebel: member price ($79.99) is ignored', () => expect(extractFixture('rebel-archery').product.priceCents).toBe(9999));
  test('Anaconda: CLUB price ($899) is ignored', () => expect(extractFixture('anaconda-tent').product.priceCents).toBe(159900));
});

describe('stock stays with JSON-LD where the store publishes it', () => {
  test.each(['centrecom-monitor', 'ple-chair', 'target-fizzer', 'myer-perfume'])('%s', (f) => {
    expect(extractFixture(f).sources.stock).toBe('jsonld');
  });
  test.each(['costco-tree', 'anaconda-tent'])('%s reads the main buy button (no availability in markup)', (f) => {
    expect(extractFixture(f).sources.stock).toBe('site');
  });
});

// Amazon AU's buy box (pages captured 2026-12-06): who sells it, who ships it,
// the availability line, and pages without a featured offer.
describe('Amazon buy box', () => {
  const buy = (f: string) => { const p = extractFixture(f).product; return [p.seller, p.shipsFrom, p.marketplace, p.availability]; };
  test('sold by Amazon itself', () => {
    expect(buy('amazon-by-amazon')).toEqual(['Amazon AU', undefined, false, 'In stock']);
    expect(buy('amazon-lego')).toEqual(['Amazon AU', undefined, false, 'In stock']);
  });
  test('a marketplace seller, shipped by Amazon or by themselves', () => {
    expect(buy('amazon-lowstock-fba')).toEqual(['THIL TRADING AU', 'Amazon', true, 'Only 4 left in stock']);
    expect(buy('amazon-instock')).toEqual(['LISEN Space', 'Amazon', true, 'In stock']);
    expect(buy('amazon-seller-ships')).toEqual(['Prismtek', undefined, true, 'In stock']);
  });
  test('temporarily out of stock (still orderable): out of stock, seller kept, short line', () => {
    expect(buy('amazon-temp-oos')).toEqual(['Amazon AU', undefined, false, 'Temporarily out of stock']);
  });
  test('currently unavailable: out of stock, no price, a successful reading', () => {
    const r = extractFixture('amazon-unavailable');
    expect([r.error, r.product.stock, r.product.priceCents, r.product.availability]).toEqual(['price_not_found', 'out_of_stock', undefined, 'Currently unavailable']);
  });
  test('no featured offer: no price (not a carousel’s), out of stock, said so', () => {
    // The trap is in the fixture: the generic reader alone finds a sponsored item's price.
    const { doc, url } = loadFixture('amazon-no-offer');
    expect(fromHeuristics(doc, new URL(url)).priceCents).toBeDefined();
    const r = extractFixture('amazon-no-offer');
    expect(r.product.title).toMatch(/^Google - TV Streamer 4K/);
    expect([r.error, r.product.priceCents, r.product.stock, r.product.seller, r.product.marketplace]).toEqual(['price_not_found', undefined, 'out_of_stock', undefined, undefined]);
    expect(r.product.availability).toBe('No featured offer: see all buying options');
  });
});

describe('Myer Marketplace', () => {
  test('a partner’s item names them; Myer’s own item says nothing (not known)', () => {
    const r = extractFixture('myer-marketplace');
    expect(r.ok).toBe(true);
    expect([r.product.marketplace, r.product.seller]).toEqual([true, 'My Plaza']);
    const own = extractFixture('myer-perfume').product;
    expect([own.marketplace, own.seller]).toEqual([undefined, undefined]);
  });
});

describe('round 5 stores', () => {
  test('Petbarn: the size in the URL wins over the page’s selected one, and the listing is pinned to that size’s page', () => {
    const { doc } = loadFixture('petbarn-sizes');
    const base = 'https://www.petbarn.com.au/p/advance-high-protein-chicken-adult-dog-food';
    const selected = extract(doc, base);
    expect(selected.product.canonicalUrl).toBe(`${base}/150910`);
    const small = extract(doc, `${base}/150909`);
    expect([small.product.title, small.product.priceCents, small.product.gtin, small.product.canonicalUrl]).toEqual(['Advance High Protein Chicken Adult Dog Food 2.5kg', 5099, '9334214150895', `${base}/150909`]);
  });

  test('Kathmandu: ?variant= reads that size; without one, the colour is in stock if any size can be bought online', () => {
    const { doc, url } = loadFixture('kathmandu-member');
    const xs = extract(doc, `${url}?variant=45479916601521`).product;
    expect([xs.title, xs.priceCents, xs.stock, xs.gtin, xs.sku]).toEqual(["Men's Andulo 2-layer Rain Jacket - Black - XS", 19998, 'in_stock', '9419788043177', 'A1067/902/XS']);
    for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) s.textContent = (s.textContent ?? '').replace(/schema\.org\/InStock/g, 'schema.org/OutOfStock');
    expect(extract(doc, url).product.stock).toBe('out_of_stock');
  });

  test('pages that aren’t products are never read as one (category, brand, info pages)', () => {
    const { doc } = loadFixture('petbarn-single');
    // A category page has the price-looking bits but no Product JSON-LD.
    doc.querySelectorAll('script[type="application/ld+json"]').forEach((s) => s.remove());
    for (const url of ['https://www.petbarn.com.au/c/brand/advance', 'https://www.chemistwarehouse.com.au/shop-online/214/sunscreen', 'https://www.priceline.com.au/join-pulserewards',
      'https://www.kathmandu.com.au/collections/rain-jackets', 'https://www.kathmandu.com.au/products/e-gift-card', 'https://www.macpac.com.au/mens/jackets/',
      'https://www.repco.com.au/oils-fluids/engine-oils-fluids/engine-oil/c/1862918079', 'https://autobarn.com.au/ab/Autobarn-Category/Oils/c/AB01',
      'https://sydneytools.com.au/category/power-tools', 'https://www.spotlightstores.com/en-au/sewing-fabrics/c/sewing-fabrics', 'https://www.spotlightstores.com/en-au/p/spotlight-egift-card',
      'https://www.ikea.com/au/en/cat/bookcases-10382/', 'https://www.davidjones.com/brand/breville', 'https://www.davidjones.com/appliances/kitchen/kettles',
      'https://www.msy.com.au/product/customise-your-pc-have-msy-build-it-38438', 'https://www.msy.com.au/category/ssd', 'https://www.teds.com.au/collections/mirrorless-cameras',
      // Camera House categories share the product URL shape: no Product JSON-LD, not a product.
      'https://www.camerahouse.com.au/printing-personalised-items-and-gift-ideas']) {
      expect(extract(doc, url).error).toBe('not_product');
    }
  });

  test('no guessed price: with the JSON-LD gone, a Chemist Warehouse page has no price rather than a carousel’s', () => {
    const { doc, url } = loadFixture('chemistwarehouse-sunscreen');
    doc.querySelectorAll('script[type="application/ld+json"]').forEach((s) => s.remove());
    // A carousel item's price the heuristic reader would take.
    doc.body.insertAdjacentHTML('beforeend', '<div class="carousel"><span class="price">$12.00</span></div>');
    const r = extract(doc, url);
    expect([r.ok, r.error, r.product.priceCents]).toEqual([false, 'price_not_found', undefined]);
    expect(fromHeuristics(doc, new URL(url)).priceCents).toBeDefined(); // the guess was there to take
  });
});
