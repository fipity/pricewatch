import { describe, expect, test } from 'vitest';
import { hintsFor, identity, policyFor, POLICIES, TRAITS, traitsFor, alertHint, FRESH_DAYS } from '../src/pricematch.ts';
import { Alerter, type Alert } from '../src/alerts.ts';
import { recordCheck } from '../src/record.ts';
import type { ItemRow } from '../src/repo.ts';
import { BROWSE_ONLY_STORES, extractors } from '@pricewatch/shared';
import { newItem, ok, silentLog, testConfig, testRepo } from './helpers.ts';

const NOW = new Date('2026-12-05T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

let nextId = 1;
/** A listing as the hint rules see it; read an hour ago, in stock. */
function row(store: string, domain: string, price: number | null, over: Partial<ItemRow> = {}): ItemRow {
  return {
    id: nextId++, group_id: 1, url: `https://www.${domain}/p/${nextId}`, store, domain, title: 'Sony WH-1000XM6 Wireless Headphones', image_url: null,
    currency: 'AUD', gtin: '4548736162624', mpn: null, sku: null, brand: 'Sony',
    alert_any_drop: 1, drop_threshold_pct: null, alert_back_in_stock: 1, target_price_cents: null, target_alerted: 0,
    price_cents: price, was_price_cents: null, stock: 'in_stock', last_status: 'ok', last_error: null,
    last_checked_at: hoursAgo(1), last_ok_at: hoursAgo(1), baseline_at: hoursAgo(100), alert_ref_cents: null,
    next_check_at: NOW.toISOString(), retry_attempt: 0, fail_streak: 0, broken_alerted: 0, paused: 0, created_at: hoursAgo(100),
    browse_only: 0, last_seen_at: null, marketplace: null, identity_ok: null, seller: null, ships_from: null, availability: null, title_edited: 0, store_stock: null, public_price_cents: null, member_price_cents: null, member_applied: 0, ...over,
  };
}
const OW = (p: number | null, o: Partial<ItemRow> = {}) => row('Officeworks', 'officeworks.com.au', p, o);
const JB = (p: number | null, o: Partial<ItemRow> = {}) => row('JB Hi-Fi', 'jbhifi.com.au', p, o);
/** A competitor whose own pages say it has no price-match policy. */
const SC = (p: number | null, o: Partial<ItemRow> = {}) => row('Scorptec', 'scorptec.com.au', p, o);

describe('policy table', () => {
  test('every policy is dated and either offers something with a source page, or says why not', () => {
    for (const p of POLICIES) {
      expect(p.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(p.summary.length).toBeGreaterThan(20);
      if (['beat', 'beat_unstated', 'match', 'may_match'].includes(p.kind)) {
        expect(p.source, p.store).toMatch(/^https:\/\//);
        expect(p.claim, p.store).toBeTruthy();
      }
      if (p.kind === 'beat') expect(p.pct).toBeGreaterThan(0);
      else expect(p.pct).toBeUndefined();
    }
  });

  test('every store pricewatch knows has a policy entry and competitor traits', () => {
    const domains = [...extractors.map((e) => new URL(`https://${domainOfExtractor(e.id)}`).hostname), ...BROWSE_ONLY_STORES.map((s) => s.domain)];
    for (const d of domains) {
      expect(policyFor(d), d).toBeTruthy();
      expect(TRAITS[d], d).toBeTruthy();
    }
  });

  test('lookups ignore www. and subdomains', () => {
    expect(policyFor('www.officeworks.com.au')?.pct).toBe(5);
    expect(policyFor('trade.bunnings.com.au')?.store).toBe('Bunnings');
    expect(traitsFor('m.ebay.com.au').marketplace).toBe('all');
    expect(traitsFor('au.tommy.com').physical).toBeNull();
  });
});

/** Each extractor's domain, from a URL it matches (extractors only expose matches()). */
function domainOfExtractor(id: string): string {
  const known: Record<string, string> = {
    'amazon-au': 'amazon.com.au', jbhifi: 'jbhifi.com.au', goodguys: 'thegoodguys.com.au', officeworks: 'officeworks.com.au', bunnings: 'bunnings.com.au',
    scorptec: 'scorptec.com.au', centrecom: 'centrecom.com.au', mwave: 'mwave.com.au', ple: 'ple.com.au', umart: 'umart.com.au',
    appliancesonline: 'appliancesonline.com.au', myer: 'myer.com.au', target: 'target.com.au', costco: 'costco.com.au',
    bcf: 'bcf.com.au', rebel: 'rebelsport.com.au', supercheap: 'supercheapauto.com.au', anaconda: 'anacondastores.com',
    chemistwarehouse: 'chemistwarehouse.com.au', priceline: 'priceline.com.au', petbarn: 'petbarn.com.au',
    kathmandu: 'kathmandu.com.au', macpac: 'macpac.com.au', repco: 'repco.com.au', autobarn: 'autobarn.com.au',
    sydneytools: 'sydneytools.com.au', spotlight: 'spotlightstores.com', ikea: 'ikea.com', davidjones: 'davidjones.com',
    msy: 'msy.com.au', camerahouse: 'camerahouse.com.au', teds: 'teds.com.au',
  };
  const d = known[id];
  if (!d) throw new Error(`new extractor ${id}: add its domain here and a policy + traits entry in pricematch.ts`);
  // Stores on a worldwide domain match only their Australian part.
  const path = ({ spotlight: '/en-au/x', ikea: '/au/en/x' } as Record<string, string>)[id] ?? '/x';
  expect(extractors.find((e) => e.id === id)!.matches(new URL(`https://www.${d}${path}`))).toBe(true);
  return d;
}

describe('identity', () => {
  const t = (title: string, gtin: string | null = null, mpn: string | null = null) => ({ title, gtin, mpn });
  test('barcodes decide when both have one (leading zeros ignored)', () => {
    expect(identity(t('A', '043859800070'), t('B', '43859800070'))).toBe('confirmed');
    expect(identity(t('Same name', '4548736162624'), t('Same name', '4548736162631'))).toBe('conflict');
  });
  test('model numbers, including store suffixes and one inside the other title', () => {
    expect(identity(t('Sony headphones', null, 'WH1000XM6B'), t('Sony WH-1000XM6 headphones'))).toBe('confirmed');
    expect(identity(t('Streamer', null, 'GA05662-AU'), t('Google TV Streamer GA05662'))).toBe('confirmed');
    expect(identity(t('Drill', null, 'R18DD3'), t('Drill', null, 'R18PD3'))).toBe('conflict');
  });
  test('titles naming two models of one family are different products (WH-1000XM5 vs XM6)', () => {
    expect(identity(t('Sony WH-1000XM5 Wireless Headphones'), t('Sony WH-1000XM6 Premium Noise Cancelling'))).toBe('conflict');
    expect(identity(t('RTX 5070 Ti graphics card ASUS TUF-RTX5070TI'), t('ASUS TUF-RTX4070TI'))).toBe('conflict');
  });
  test('nothing to compare → unconfirmed', () => {
    expect(identity(t('Cast iron grill press'), t('Grill press weight with wooden handle'))).toBe('unconfirmed');
  });
});

describe('hints', () => {
  test('Officeworks beats a cheaper in-stock competitor by 5%, both texts say so', () => {
    const ow = OW(41800), jb = SC(39900);
    const [h, ...rest] = hintsFor([ow, jb], NOW);
    expect(rest).toEqual([]);
    // Officeworks counts their delivery; Scorptec's isn't known, so the hint says to add it.
    expect(h).toMatchObject({ matcherItemId: ow.id, competitorItemId: jb.id, kind: 'beat', pct: 5, resultCents: 37905, identity: 'confirmed', competitorDeliveryCents: null,
      caveats: ['Officeworks counts Scorptec’s delivery, which pricewatch doesn’t know: add it'] });
    expect(h!.text).toBe('Scorptec has it for $399: Officeworks beats that by 5%, about $379.05');
    expect(h!.competitorText).toBe('Officeworks beats this by 5%: show them $399 at Scorptec, about $379.05');
    expect(h!.policy.claim).toMatch(/1300 633 423/);
  });

  test('no hint when the competitor is dearer, equal, not in stock, unpriced, stale or paused', () => {
    expect(hintsFor([OW(41800), SC(41800)], NOW)).toEqual([]);
    expect(hintsFor([OW(41800), SC(42000)], NOW)).toEqual([]);
    expect(hintsFor([OW(41800), SC(39900, { stock: 'out_of_stock' })], NOW)).toEqual([]);
    expect(hintsFor([OW(41800), SC(39900, { stock: 'unknown' })], NOW)).toEqual([]);
    expect(hintsFor([OW(41800), SC(null)], NOW)).toEqual([]);
    expect(hintsFor([OW(41800), SC(39900, { last_ok_at: hoursAgo(FRESH_DAYS * 24 + 1) })], NOW)).toEqual([]);
    expect(hintsFor([OW(41800), SC(39900, { paused: 1 })], NOW)).toHaveLength(0);
  });

  test('no hint when the matcher can’t sell it (out of stock or no price), or for two listings at one store', () => {
    expect(hintsFor([OW(41800, { stock: 'out_of_stock' }), SC(39900)], NOW)).toEqual([]);
    expect(hintsFor([OW(null), SC(39900)], NOW)).toEqual([]);
    expect(hintsFor([OW(41800), OW(39900)], NOW)).toEqual([]);
  });

  test('stores without a confirmed policy never offer: The Good Guys, Scorptec, unknown shops', () => {
    expect(hintsFor([row('The Good Guys', 'thegoodguys.com.au', 41800), SC(39900)], NOW)).toEqual([]);
    expect(hintsFor([SC(41800), row('Tommy', 'au.tommy.com', 39900)], NOW)).toEqual([]);
    expect(hintsFor([row('Tommy', 'au.tommy.com', 41800), SC(39900)], NOW)).toEqual([]);
  });

  test('JB Hi-Fi decides case by case: “may match”, by live chat or phone', () => {
    const [h] = hintsFor([JB(41800), OW(39900)], NOW);
    expect(h).toMatchObject({ kind: 'may_match' });
    expect(h!.text).toBe('Officeworks has it for $399: JB Hi-Fi may match that');
    expect(POLICIES.find((p) => p.domain === 'jbhifi.com.au')!.claim).toMatch(/Live chat or 13 52 44/);
  });

  test('Petbarn matches .com.au competitors only (its own page says so)', () => {
    const pb = row('Petbarn', 'petbarn.com.au', 17599);
    expect(hintsFor([pb, row('Kogan', 'kogan.com', 15000)], NOW)).toEqual([]);
    expect(hintsFor([pb, row('Anaconda', 'anacondastores.com', 15000)], NOW)).toEqual([]);
    const [h] = hintsFor([pb, row('Chemist Warehouse', 'chemistwarehouse.com.au', 15000, { marketplace: 0 })], NOW);
    expect(h).toMatchObject({ kind: 'match', resultCents: 15000 });
  });

  test('a different model in the same product gets no hint (the live WH-1000XM5 at Myer)', () => {
    const myer = row('Myer', 'myer.com.au', 38995, { gtin: null, title: 'Sony WH-1000XM5 Premium Noise Cancelling Wireless Over-Ear Headphones in Black' });
    expect(hintsFor([OW(41800, { mpn: 'WH1000XM6B' }), myer], NOW)).toEqual([]);
  });

  test('nothing to compare: the hint comes with "check it’s the same model"', () => {
    const [h] = hintsFor([OW(41800, { gtin: null, title: 'Grill press' }), SC(39900, { gtin: null, title: 'Grill press weight' })], NOW);
    expect(h!.identity).toBe('unconfirmed');
    expect(h!.caveats[0]).toMatch(/same model/);
  });

  test('the cheapest eligible competitor wins; several matchers are sorted by what you’d pay', () => {
    const ow = OW(45000), bun = row('Bunnings', 'bunnings.com.au', 46000);
    const jb = SC(42000), gg = row('The Good Guys', 'thegoodguys.com.au', 40000);
    const hints = hintsFor([ow, bun, jb, gg], NOW);
    expect(hints.map((h) => [h.matcherStore, h.competitorStore, h.resultCents])).toEqual([
      ['Bunnings', 'The Good Guys', 36000],
      ['Officeworks', 'The Good Guys', 38000],
    ]);
    expect(hints[0]!.caveats).toContain('Not for items Bunnings Marketplace sellers sell (labelled “Marketplace” on the Bunnings page)');
  });

  test('marketplace items as the page says: a Bunnings Marketplace listing never beats; a competitor’s marketplace seller doesn’t count where excluded', () => {
    const bun = (marketplace: number | null) => row('Bunnings', 'bunnings.com.au', 46000, { marketplace });
    expect(hintsFor([bun(1), OW(41800)], NOW)).toEqual([]);
    const [own] = hintsFor([bun(0), OW(41800)], NOW);
    expect(own!.caveats).toEqual([]); // known to be Bunnings' own: nothing to check
    const [unknown] = hintsFor([bun(null), OW(41800)], NOW);
    expect(unknown!.caveats).toContain('Not for items Bunnings Marketplace sellers sell (labelled “Marketplace” on the Bunnings page)');
    // Bunnings Marketplace as the cheaper listing: Officeworks leaves out marketplace sellers.
    expect(hintsFor([OW(50000), bun(1)], NOW)).toEqual([]);
    expect(hintsFor([OW(50000), bun(0)], NOW)).toHaveLength(1);
  });

  test('marketplaces: eBay never counts where they’re excluded; Amazon only "if sold by Amazon AU itself"', () => {
    const ebay = row('eBay', 'ebay.com.au', 30000, { browse_only: 1, last_ok_at: null, last_seen_at: hoursAgo(5) });
    expect(hintsFor([OW(41800), ebay], NOW)).toEqual([]);
    const amazon = row('Amazon AU', 'amazon.com.au', 39900);
    const [h] = hintsFor([OW(41800), amazon], NOW);
    expect(h!.caveats).toContain('Only if Amazon AU sells it itself, not a marketplace seller');
    // Umart names Amazon and eBay as excluded.
    expect(hintsFor([row('Umart', 'umart.com.au', 41800), amazon], NOW)).toEqual([]);
    // Bunnings doesn't exclude them; the hint still warns.
    const [b] = hintsFor([row('Bunnings', 'bunnings.com.au', 41800), amazon], NOW);
    expect(b!.caveats).toContain('Amazon AU may be selling it for a marketplace seller');
  });

  test('Amazon’s buy box read: sold by Amazon AU has no caveat; a named marketplace seller is left out where excluded, named where not', () => {
    const byAmazon = row('Amazon AU', 'amazon.com.au', 39900, { marketplace: 0, seller: 'Amazon AU' });
    const [h] = hintsFor([OW(41800), byAmazon], NOW);
    expect(h!.caveats).toEqual(['Officeworks counts Amazon AU’s delivery, which pricewatch doesn’t know: add it']); // no seller caveat
    const seller = row('Amazon AU', 'amazon.com.au', 39900, { marketplace: 1, seller: 'Prismtek' });
    expect(hintsFor([OW(41800), seller], NOW)).toEqual([]);
    const [b] = hintsFor([row('Bunnings', 'bunnings.com.au', 41800), seller], NOW);
    expect(b!.caveats).toContain('Sold by Prismtek, a marketplace seller on Amazon AU');
  });

  test('Myer and Anaconda need a competitor with physical stores: not Amazon, Kogan, or stores we aren’t sure about', () => {
    const myer = (p: number) => row('Myer', 'myer.com.au', p, { marketplace: 0 }); // sold by Myer itself
    expect(hintsFor([myer(41800), row('Amazon AU', 'amazon.com.au', 39900)], NOW)).toEqual([]);
    expect(hintsFor([myer(41800), row('Mwave', 'mwave.com.au', 39900)], NOW)).toEqual([]);
    expect(hintsFor([myer(41800), row('Costco', 'costco.com.au', 39900)], NOW)).toEqual([]); // membership pricing
    const [h] = hintsFor([myer(41800), SC(39900)], NOW);
    expect(h).toMatchObject({ kind: 'may_match', resultCents: 39900 });
    expect(h!.text).toBe('Scorptec has it for $399: Myer may match that');
  });

  test('Supercheap says it beats but not by how much: "under" the price, never an invented %', () => {
    const [h] = hintsFor([row('Supercheap Auto', 'supercheapauto.com.au', 5000), row('Repco', 'repco.com.au', 4500)], NOW);
    expect(h).toMatchObject({ kind: 'beat_unstated', pct: null, resultCents: 4500 });
    expect(h!.competitorText).toBe('Supercheap Auto says it beats this: show them $45 at Repco, under $45');
  });

  test('Appliances Online agency brands are left out (brand or title)', () => {
    const ao = (o: Partial<ItemRow>) => row('Appliances Online', 'appliancesonline.com.au', 300000, o);
    expect(hintsFor([ao({ brand: 'Miele', title: 'Miele dishwasher' }), SC(280000, { title: 'Miele dishwasher' })], NOW)).toEqual([]);
    expect(hintsFor([ao({ brand: null, title: 'Speed Queen washer' }), SC(280000, { title: 'Speed Queen washer' })], NOW)).toEqual([]);
    expect(hintsFor([ao({ brand: 'Samsung', title: 'Samsung washer' }), SC(280000, { title: 'Samsung washer' })], NOW)).toHaveLength(1);
  });

  test('a browse-only competitor counts while its last visit is fresh, with its age', () => {
    const hn = row('Harvey Norman', 'harveynorman.com.au', 39900, { browse_only: 1, last_ok_at: null, last_seen_at: hoursAgo(30) });
    const [h] = hintsFor([OW(41800), hn], NOW);
    expect(h!.competitorBrowseOnly).toBe(true);
    expect(h!.caveats).toContain('Harvey Norman’s price was seen 30 h ago, when you visited');
  });

  test('delivery: counted where the policy says “their price including delivery”, from the delivery table', () => {
    const myer = (p: number) => row('Myer', 'myer.com.au', p, { marketplace: 0 }); // sold by Myer itself
    // Myer: $9.95 under $99. $40 + $9.95 = $49.95 is under Officeworks' $50: beaten by 5% of $49.95.
    const [h] = hintsFor([OW(5000), myer(4000)], NOW);
    expect(h).toMatchObject({ competitorDeliveryCents: 995, resultCents: 4745, caveats: [] });
    expect(h!.text).toBe('Myer has it for $49.95 with delivery: Officeworks beats that by 5%, about $47.45');
    expect(h!.competitorText).toBe('Officeworks beats this by 5%: show them $49.95 with delivery at Myer, about $47.45');
    // $41 + $9.95 isn't cheaper than $50: no hint.
    expect(hintsFor([OW(5000), myer(4100)], NOW)).toEqual([]);
    // Over $99 Myer delivers free: the plain price.
    expect(hintsFor([OW(41800), myer(39900)], NOW)[0]).toMatchObject({ competitorDeliveryCents: 0, text: 'Myer has it for $399: Officeworks beats that by 5%, about $379.05' });
    // Petbarn compares the display price without delivery: nothing added, no caveat.
    const [p] = hintsFor([row('Petbarn', 'petbarn.com.au', 5000), row('Pet Circle', 'petcircle.com.au', 4000)], NOW);
    expect(p?.competitorDeliveryCents).toBeUndefined();
  });

  test('an old policy reading is flagged', () => {
    const later = new Date('2027-08-01T00:00:00Z');
    const [h] = hintsFor([OW(41800, { last_ok_at: later.toISOString() }), SC(39900, { last_ok_at: later.toISOString() })], later);
    expect(h!.caveats.some((c) => /^The Officeworks policy was read \d+ months ago/.test(c))).toBe(true);
  });

  test('alert line: as the cheaper listing first, else as the store that would match', () => {
    const ow = OW(41800), jb = SC(39900), gg = row('The Good Guys', 'thegoodguys.com.au', 42000);
    const hints = hintsFor([ow, jb, gg], NOW);
    expect(alertHint(jb.id, hints)).toBe('Officeworks beats this by 5%: show them $399 at Scorptec, about $379.05 (a hint, not a promise)');
    expect(alertHint(ow.id, hints)).toBe('Scorptec has it for $399: Officeworks beats that by 5%, about $379.05 (a hint, not a promise)');
    expect(alertHint(gg.id, hints)).toBeNull();
  });
});

describe('alerts carry the hint without changing what is alerted', () => {
  const cfg = testConfig({ RETRY_DELAYS_SECONDS: '' });
  async function setup() {
    const repo = testRepo();
    const sent: Alert[] = [];
    const alerter = new Alerter(repo, cfg, async (a) => { sent.push(a); }, silentLog);
    const ow = repo.createItem(newItem({ url: 'https://www.officeworks.com.au/p/1', store: 'Officeworks', domain: 'officeworks.com.au', title: 'Sony WH-1000XM6', gtin: '4548736162624' }));
    const jb = repo.createItem(newItem({ url: 'https://www.scorptec.com.au/p/1', store: 'Scorptec', domain: 'scorptec.com.au', title: 'Sony WH-1000XM6', gtin: '4548736162624', groupId: ow.group_id }));
    let h = 0;
    const check = async (id: number, cents: number) => {
      h++;
      const t = new Date(Date.UTC(2026, 11, 1, h));
      return alerter.onCheck(recordCheck(repo, cfg, id, ok({ priceCents: cents }), 'schedule', t, t)!);
    };
    await check(ow.id, 41800); await check(jb.id, 41900); // baselines
    return { repo, sent, check, ow, jb };
  }

  test('a drop at the competitor names the store that beats it', async () => {
    const s = await setup();
    const [a] = await s.check(s.jb.id, 39900);
    expect(a!.kind).toBe('drop');
    expect(a!.message.split('\n')).toEqual(['$419 → $399 (−4.8%) at Scorptec', 'Officeworks beats this by 5%: show them $399 at Scorptec, about $379.05 (a hint, not a promise)']);
    expect(a!.dedupeKey).toMatch(new RegExp(`^${s.jb.id}:price:39900:\\d+$`));
  });

  test('a drop at the matcher only gets a line while a sibling is still cheaper', async () => {
    const s = await setup();
    await s.check(s.jb.id, 39900);
    const [a] = await s.check(s.ow.id, 41000);
    expect(a!.message).toMatch(/Scorptec has it for \$399: Officeworks beats that by 5%/);
    const [b] = await s.check(s.ow.id, 39000);
    expect(b!.message).not.toMatch(/hint/);
  });

  test('a hint never makes an alert: a price rise at the competitor sends nothing, and no-drop settings hold', async () => {
    const s = await setup();
    expect(await s.check(s.jb.id, 42000)).toEqual([]);
    s.repo.updateItem(s.jb.id, { alert_any_drop: 0 });
    expect(await s.check(s.jb.id, 41000)).toEqual([]); // small drop, alerts off: still nothing although a hint applies
    expect(s.sent).toHaveLength(0);
  });
});
