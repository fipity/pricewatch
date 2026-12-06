import { readdirSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { extractors, MAX_RESULTS, search } from '../src/index.ts';
import { loadFixture } from './helpers.ts';

// Saved, trimmed search result pages (./dev.sh search <store> "<query>" --save <store>).
// Expected values were read off the live pages when they were captured (2026-12-04).
const cases = [
  { store: 'jbhifi', name: 'JB Hi-Fi', count: 10, first: { title: 'Google TV Streamer 4K', price: 21900, path: '/products/google-tv-streamer-4k' } },
  { store: 'goodguys', name: 'The Good Guys', count: 10, first: { title: /^TCL 55" P7LS QLED Google TV/, price: 74500, path: '/tcl-55-inches-p7ls-qled-google-tv-with-gemini-2026-55p7ls' } },
  { store: 'officeworks', name: 'Officeworks', count: 7, first: { title: 'Fellowes LX820 Classic Desktop Stapler Full Strip White', price: 2100, path: '/shop/officeworks/p/fellowes-lx820-classic-desktop-stapler-full-strip-white-fel5011401' } },
  { store: 'bunnings', name: 'Bunnings', count: 10, first: { title: 'Ryobi 18V ONE+ Drill Driver Starter Kit R18DD22', price: 9998, path: '/ryobi-18v-one-drill-driver-starter-kit-r18dd22_p0715241' } },
  { store: 'amazon-au', name: 'Amazon AU', count: 10, first: { title: /^TV Streamer 4K - Fast Streaming/, price: undefined, path: '/dp/B0DXPLM96D' } },
  { store: 'scorptec', name: 'Scorptec', count: 10, first: { title: 'Ubiquiti USW Flex Mini 5 Port Gigabit Switch', price: 5600, path: '/product/networking/switches/83078-usw-flex-mini' } },
  { store: 'centrecom', name: 'Centre Com', count: 10, first: { title: 'Samsung ViewFinity S7 S70H 32" 4K UHD VA Monitor', price: 31900, path: '/samsung-viewfinity-s7-s70h-27-169-uhd-ips-monitor' } },
  { store: 'ple', name: 'PLE', count: 1, first: { title: 'Ubiquiti UniFi Flex 5-Port 2.5GbE Switch', price: 10900, path: '/products/672828/ubiquiti-unifi-flex-5-port-25gbe-switch', mpn: 'USW-Flex-2.5G-5' } },
  { store: 'umart', name: 'Umart', count: 4, first: { title: 'Western Digital 8TB Red Plus 5640RPM 3.5in NAS Hard Drive (WD80EFPX)', price: 53900, path: '/product/western-digital-8tb-red-plus-5640rpm-3-5in-nas-hard-drive-wd80efpx-76324' } },
  { store: 'appliancesonline', name: 'Appliances Online', count: 10, first: { title: 'Haier 8.5kg Front Load Washing Machine White HWF85KW1', price: 66200, path: '/product/haier-85kg-front-load-washing-machine-white-hwf85kw1/' } },
  { store: 'myer', name: 'Myer', count: 10, first: { title: 'Breville The Soft Top Luxe Kettle BKE735ANB2IAN1 in Almond Nougat Brass', price: 22900, path: '/p/breville-the-soft-top-luxe-kettle-bke735anb2ian1-in-almond-nougat-brass' } },
  { store: 'target', name: 'Target', count: 10, first: { title: 'OXX Beauty Bath Fizzer 100g, Berry Scented', price: 300, path: '/p/oxx-beauty-bath-fizzer-1-g-berry-scented/72854167' } },
  { store: 'costco', name: 'Costco', count: 2, first: { title: 'Breville Barista Express Coffee Machine BES875BSS', price: 54999, path: '/Appliances/Coffee-Drink-Makers/Coffee-Espresso-Machines/Breville-Barista-Express-Coffee-Machine-BES875BSS/p/50634' } },
  { store: 'bcf', name: 'BCF', count: 10, first: { title: 'Shimano Sahara Spinning Combo', price: 19999, path: '/p/shimano-sahara-spinning-combo/M675700.html' } },
  { store: 'rebel', name: 'Rebel', count: 10, first: { title: 'Garmin Forerunner 965 Watch - Black', price: 59900, path: '/p/garmin-forerunner-965-watch---black-659556.html' } },
  { store: 'supercheap', name: 'Supercheap Auto', count: 10, first: { title: 'Castrol MAGNATEC 10W-40 Semi Synthetic Engine Oil API SQ 5 Litre', price: 5389, path: '/p/castrol-castrol-magnatec-10w-40-semi-synthetic-engine-oil-api-sq-5-litre/1733.html' } },
  // Cards show "FULL PRICE $89.99 | CLUB $…": the price everyone pays, not the members' one.
  { store: 'anaconda', name: 'Anaconda', count: 10, first: { title: 'OZtrail Getaway Camping Chair', price: 8999, path: '/en-au/p/oztrail-getaway-camping-chair/BP90092206-grey' } },
  // A "Half price RRP" badge's alt text is on the first card: the name is the link's text.
  { store: 'chemistwarehouse', name: 'Chemist Warehouse', count: 10, first: { title: 'Cancer Council SPF 50+ Ultra 1 Litre', price: 2297, path: '/buy/76959/cancer-council-spf-50-ultra-1-litre' } },
  { store: 'priceline', name: 'Priceline', count: 8, first: { title: 'Banana Boat Sport SmartMist™ Sunscreen Spray SPF50+ 200mL', price: 1400, path: '/product/92662/banana-boat-sport-smartmist-sunscreen-spray-spf50-200ml' } },
  // The price everyone pays, not the Friends for Life member price; links name a size.
  { store: 'petbarn', name: 'Petbarn', count: 10, first: { title: 'Advance High Protein Lamb Adult Dog Food', price: 17599, path: '/p/advance-high-protein-lamb-adult-dog-food/150912' } },
  // Regular price, not Member; the image's alt text names the colour.
  { store: 'kathmandu', name: 'Kathmandu', count: 10, first: { title: "Women's Andulo 2-layer Rain Jacket - Dew Drop", price: 19998, path: '/products/andulo-wmns-rain-jacket-v3-dew-drop' } },
  { store: 'macpac', name: 'Macpac', count: 2, first: { title: 'Macpac Men’s Overcast Rain Jacket', price: 29999, path: '/macpac-mens-overcast-rain-jacket/123549.html' } },
  { store: 'repco', name: 'Repco', count: 10, first: { title: 'Penrite HPR 5 Full Synthetic 5W-40 Engine Oil 7L - HPR05007', price: 14200, path: '/oils-fluids/engine-oils-fluids/engine-oil/penrite-hpr-5-full-synthetic-5w-40-engine-oil-7l-hpr05007/p/A5433641', mpn: 'HPR05007' } },
  { store: 'sydneytools', name: 'Sydney Tools', count: 9, first: { title: 'Makita DHR242Z 18V Li-ion SDS Plus Brushless Rotary Hammer Drill - Skin Only', price: 44900, path: '/product/makita-dhr242z-18v-li-ion-sds-plus-brushless-rotary-hammer-drill-skin-only' } },
  { store: 'spotlight', name: 'Spotlight', count: 1, first: { title: 'Brother JV1400 Sewing Machine', price: 22000, path: '/en-au/p/brother-jv1400-sewing-machine/BP80386651-white-pink' } },
  { store: 'ikea', name: 'IKEA', count: 10, first: { title: 'BILLY, Bookcase, white, 80x28x202 cm', price: 12900, path: '/au/en/p/billy-bookcase-white-10616564/' } },
  // Sale price first ("Price is now $339.15, it was $399.00").
  { store: 'davidjones', name: 'David Jones', count: 10, first: { title: 'Breville BKT735BST the Luxe Duo 2 Slice Toaster & Kettle Pack Black Stainless Steel', price: 33915, path: '/product/breville-bkt735bst-the-luxe-duo-2-slice-toaster-and-kettle-pack-black-stainless-steel-28979498' } },
  { store: 'msy', name: 'MSY', count: 7, first: { title: 'Samsung 990 Pro 2TB PCIe 4.0 M.2 2280 NVMe SSD (MZ-V9P2T0BW)', price: 76900, path: '/product/samsung-990-pro-2tb-pcie-4-0-m-2-2280-nvme-ssd-mz-v9p2t0bw-66090', mpn: 'MZ-V9P2T0BW' } },
  { store: 'camerahouse', name: 'Camera House', count: 9, first: { title: 'Sony A7 IV Compact System Camera (Body Only)', price: 286900, path: '/sony-a7-iv-compact-system-camera-body-only' } },
  // Nosto's results only: not the hidden native grid (single-use cameras) or the carousel.
  { store: 'teds', name: "Ted's Cameras", count: 10, first: { title: 'Sony A7 IV Body Only', price: 299995, path: '/products/sony-a7-mark-iv-body-only' } },
  // A part-number search (finds search by model number first).
  { store: 'autobarn', name: 'Autobarn', count: 2, first: { title: 'Penrite 5W-30 Full Synthetic Engine Oil 10L', price: 12999, path: '/ab/Autobarn-Category/Shop-our-Full-Range-by-Brand-at-Autobarn/Penrite/Penrite-5W-30-Full-Synthetic-Engine-Oil-10L/p/OA04724' } },
] as const;

const run = (fixture: string) => {
  const { doc, url } = loadFixture(fixture);
  return { r: search(doc, url), doc, url };
};

test('every searchable store has a search fixture case', () => {
  const searchable = extractors.filter((e) => e.search).map((e) => e.id).sort();
  expect(cases.map((c) => c.store).sort()).toEqual(searchable);
  expect(readdirSync(`${import.meta.dirname}/fixtures/search`).map((f) => f.replace(/\.html$/, '')).sort()).toEqual(searchable);
});

describe.each(cases)('search: $store', (c) => {
  const { r } = run(`search/${c.store}`);
  test('reads the results', () => {
    expect(r).toMatchObject({ ok: true, store: c.name, extractor: c.store, landedOnProduct: false });
    expect(r.results).toHaveLength(c.count);
  });
  test('first result', () => {
    const f = r.results[0]!;
    if (typeof c.first.title === 'string') expect(f.title).toBe(c.first.title); else expect(f.title).toMatch(c.first.title);
    expect(f.priceCents).toBe(c.first.price);
    expect(new URL(f.url).pathname).toBe(c.first.path);
    if ('mpn' in c.first) expect(f.mpn).toBe(c.first.mpn);
  });
  test('only this store\'s product pages, clean and unique', () => {
    const ex = extractors.find((e) => e.id === c.store)!;
    const urls = r.results.map((x) => x.url);
    expect(new Set(urls).size).toBe(urls.length);
    for (const u of urls) {
      const url = new URL(u);
      expect(ex.matches(url)).toBe(true);
      expect(ex.isProductUrl!(url)).toBe(true);
      expect(url.search + url.hash).toBe('');
    }
    for (const x of r.results) expect(x.title.trim()).toBe(x.title);
    expect(r.results.length).toBeLessThanOrEqual(MAX_RESULTS);
  });
});

describe('search details', () => {
  test('Amazon: sponsored results are skipped and links become /dp/<ASIN>', () => {
    const { r, doc } = run('search/amazon-au');
    // The same product can be shown both sponsored and as an ordinary result: each
    // result must come from an ordinary card.
    const cards = [...doc.querySelectorAll('[data-component-type="s-search-result"][data-asin]')];
    const isAd = (c: Element) => !!c.querySelector('.puis-sponsored-label-text');
    expect(cards.filter(isAd).length).toBeGreaterThan(0);
    const organic = cards.filter((c) => !isAd(c)).map((c) => c.getAttribute('data-asin'));
    for (const x of r.results) {
      expect(x.url).toMatch(/^https:\/\/www\.amazon\.com\.au\/dp\/[A-Z0-9]{10}$/);
      expect(organic).toContain(x.url.slice(-10));
    }
  });

  test('a search that opened the product page returns that product', () => {
    const { r } = run('scorptec-sale-oos');
    expect(r).toMatchObject({ ok: true, landedOnProduct: true, store: 'Scorptec' });
    expect(r.results).toEqual([{ url: 'https://www.scorptec.com.au/product/networking/switches/114545-usw-flex-2.5g-5', title: expect.stringMatching(/^Ubiquiti UniFi Flex Mini 5 Port 2\.5Gbe/), priceCents: 9700, mpn: undefined, gtin: '810084696132' }]);
    const ple = run('ple-chair').r;
    expect(ple.landedOnProduct).toBe(true);
    expect(ple.results[0]).toMatchObject({ priceCents: 58900, mpn: 'BB-683148' });
  });

  test('a category page is not a product page, and has no result cards to read', () => {
    const { r } = run('scorptec-category');
    expect(r).toMatchObject({ ok: false, error: 'no_results', landedOnProduct: false, results: [] });
  });

  test('stores without a search reader say so', () => {
    expect(run('mwave-surge').r).toMatchObject({ ok: false, error: 'not_searchable', store: 'Mwave', results: [] });
    expect(run('generic/heuristics').r).toMatchObject({ ok: false, error: 'not_searchable', extractor: 'generic' });
  });

  test('product-URL rules: categories, brands and services are not products', () => {
    const is = (id: string, href: string) => extractors.find((e) => e.id === id)!.isProductUrl!(new URL(href));
    expect(is('scorptec', 'https://www.scorptec.com.au/product/networking/switches')).toBe(false);
    expect(is('scorptec', 'https://www.scorptec.com.au/product/networking/switches/113322-es205gp')).toBe(true);
    expect(is('jbhifi', 'https://www.jbhifi.com.au/collections/tvs')).toBe(false);
    expect(is('bunnings', 'https://www.bunnings.com.au/products/tools')).toBe(false);
    expect(is('amazon-au', 'https://www.amazon.com.au/gp/cart/view.html')).toBe(false);
    expect(is('centrecom', 'https://www.centrecom.com.au/cart')).toBe(false);
  });
});
