import { parsePriceCents } from '../money.ts';
import { stockFromText } from '../stock.ts';
import { attr, clean, hostIs, text } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { cardSearch, q } from './_search.ts';

/** How Amazon AU names itself as the seller (checked on its own listings, 2026-12-06). */
const AMAZON = 'Amazon AU';

/** An element's text without its inline scripts and styles. */
function visible(el: Element | null): string | undefined {
  if (!el) return undefined;
  const c = el.cloneNode(true) as Element;
  c.querySelectorAll('script, style').forEach((x) => x.remove());
  return clean(c.textContent) || undefined;
}

/** "Temporarily out of stock. Order now and…" → "Temporarily out of stock". */
function shortAvailability(t: string | undefined): string | undefined {
  const first = t?.split(/(?<=[a-z0-9)])\.\s/i)[0]?.replace(/\.$/, '').trim();
  return first ? first.slice(0, 80) : undefined;
}

const ASIN = /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:[/?]|$)/;

/** Amazon has no JSON-LD on product pages, so everything comes from the DOM. */
export const amazonAu: Extractor = {
  id: 'amazon-au',
  store: 'Amazon AU',
  matches: (url) => hostIs(url, 'amazon.com.au'),
  isProductUrl: (url) => ASIN.test(url.pathname),
  // Sponsored placements are skipped; links become /dp/<ASIN>.
  search: cardSearch({
    url: (s) => `https://www.amazon.com.au/s?k=${q(s)}`,
    cards: '[data-component-type="s-search-result"][data-asin]',
    sponsored: '.puis-sponsored-label-text, [data-component-type="sp-sponsored-result"]',
    link: (card) => (card.getAttribute('data-asin') ? `/dp/${card.getAttribute('data-asin')}` : null),
    // Some cards have a brand line in its own h2 above the title: the longest h2 is the title.
    title: (card) => [...card.querySelectorAll('h2')].map((e) => e.textContent ?? '').sort((a, b) => b.trim().length - a.trim().length)[0],
    price: '.a-price:not(.a-text-price) .a-offscreen',
    isProductUrl: (url) => ASIN.test(url.pathname),
  }),
  extract(doc, url) {
    const asin = url.pathname.match(ASIN)?.[1];
    const title = text(doc, '#productTitle');
    if (!asin && !title) return null;

    // The buy box price. Amazon renders several price blocks (Prime upsells, other
    // sellers); the "price to pay" inside corePriceDisplay is the one shown big.
    const priceText =
      text(doc, '#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen') ??
      text(doc, '#corePriceDisplay_desktop_feature_div .apex-pricetopay-value .a-offscreen') ??
      text(doc, '#corePrice_feature_div .a-price .a-offscreen') ??
      text(doc, '#apex_desktop .a-price .a-offscreen') ??
      text(doc, '#tp_price_block_total_price_ww .a-offscreen') ??
      text(doc, '#price_inside_buybox') ??
      text(doc, '#priceblock_dealprice, #priceblock_ourprice');
    // RRP / "List Price" shown struck through.
    const wasText =
      text(doc, '#corePriceDisplay_desktop_feature_div .basisPrice .a-offscreen') ??
      text(doc, '#corePriceDisplay_desktop_feature_div .a-text-price .a-offscreen') ??
      text(doc, '#corePrice_feature_div .a-text-price .a-offscreen');

    // #availability holds inline scripts (JSON) next to the visible words.
    const availability = visible(doc.querySelector('#availability')) ?? visible(doc.querySelector('#outOfStock'));
    const unavailable = /currently unavailable|out of stock/i.test(availability ?? '') || !!doc.querySelector('#outOfStock');
    const buyable = !!doc.querySelector('#add-to-cart-button, #buy-now-button');
    // No featured offer ("See All Buying Options", often when sellers' prices are
    // higher than usual): Amazon shows no price of its own. Nothing to buy at a
    // price here, so no price (and no guess from the page's carousels) and out of stock.
    const noOffer = !buyable && !priceText && !unavailable && !!doc.querySelector('#buybox-see-all-buying-choices, #buybox-see-all-buying-choices-announce');
    let stock = unavailable || noOffer ? 'out_of_stock' as const : stockFromText(availability);
    // "Only 3 left in stock", "Usually dispatched within…" both mean you can buy it.
    if (!stock && availability && /left in stock|dispatched|ships within|in stock/i.test(availability)) stock = 'in_stock';
    if (!stock && buyable) stock = 'in_stock';

    // The buy box's seller: "Sold by" (with "Ships from" above it) or "Shipper / Seller".
    // The first row in the buy box; a used offer's row never names it.
    const row = (sel: string) => [...doc.querySelectorAll(`#buybox ${sel}, ${sel}`)].find((e) => !e.closest('[id^="usedAccordionRow"]'));
    const seller = noOffer ? undefined : clean(row('#merchantInfoFeature_feature_div')?.querySelector('.offer-display-feature-text-message')?.textContent) || undefined;
    const shipsFromText = noOffer ? undefined : clean(row('#fulfillerInfoFeature_feature_div')?.querySelector('.offer-display-feature-text-message')?.textContent) || undefined;
    const shipsFrom = shipsFromText && shipsFromText !== seller ? shipsFromText : undefined;

    let mpn: string | undefined;
    for (const row of doc.querySelectorAll('#productDetails_feature_div tr, #detailBullets_feature_div li')) {
      const t = clean(row.textContent);
      const m = t.match(/(?:Item )?model number\s*:?\s*‎?\s*([^\s‎][^‎]*?)\s*$/i);
      if (m) { mpn = clean(m[1]).replace(/^[:‎‏\s]+/, ''); break; }
    }

    return {
      isProduct: true,
      // What the buy box says is the whole story: no price here means none, not a guess.
      settled: ['priceCents', 'wasPriceCents', 'stock', 'seller', 'shipsFrom', 'availability', 'marketplace'],
      title,
      priceCents: (unavailable || noOffer) && !priceText ? undefined : parsePriceCents(priceText),
      wasPriceCents: parsePriceCents(wasText),
      currency: 'AUD',
      stock,
      imageUrl: attr(doc, '#landingImage', 'data-old-hires') || attr(doc, '#landingImage', 'src') || attr(doc, '#imgBlkFront', 'src'),
      sku: asin,
      mpn,
      seller,
      shipsFrom,
      // Sold by Amazon itself, or a marketplace seller (whoever ships it).
      marketplace: seller ? seller !== AMAZON : undefined,
      availability: noOffer ? 'No featured offer: see all buying options' : shortAvailability(availability),
      brand: text(doc, '#bylineInfo')?.replace(/^(Visit the |Brand: )/i, '').replace(/ Store$/i, ''),
    };
  },
};
