import { parsePriceCents } from '../money.ts';
import { stockFromText } from '../stock.ts';
import { attr, clean, hostIs, text } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { cardSearch, q } from './_search.ts';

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

    const availability = text(doc, '#availability') ?? text(doc, '#outOfStock');
    const unavailable = /currently unavailable|out of stock/i.test(availability ?? '') || !!doc.querySelector('#outOfStock');
    let stock = unavailable ? 'out_of_stock' as const : stockFromText(availability);
    // "Only 3 left in stock", "Usually dispatched within…" both mean you can buy it.
    if (!stock && availability && /left in stock|dispatched|ships within|in stock/i.test(availability)) stock = 'in_stock';
    if (!stock && doc.querySelector('#add-to-cart-button, #buy-now-button')) stock = 'in_stock';

    let mpn: string | undefined;
    for (const row of doc.querySelectorAll('#productDetails_feature_div tr, #detailBullets_feature_div li')) {
      const t = clean(row.textContent);
      const m = t.match(/(?:Item )?model number\s*:?\s*‎?\s*([^\s‎][^‎]*?)\s*$/i);
      if (m) { mpn = clean(m[1]).replace(/^[:‎‏\s]+/, ''); break; }
    }

    return {
      isProduct: true,
      title,
      priceCents: unavailable && !priceText ? undefined : parsePriceCents(priceText),
      wasPriceCents: parsePriceCents(wasText),
      currency: 'AUD',
      stock,
      imageUrl: attr(doc, '#landingImage', 'data-old-hires') || attr(doc, '#landingImage', 'src') || attr(doc, '#imgBlkFront', 'src'),
      sku: asin,
      mpn,
      brand: text(doc, '#bylineInfo')?.replace(/^(Visit the |Brand: )/i, '').replace(/ Store$/i, ''),
    };
  },
};
