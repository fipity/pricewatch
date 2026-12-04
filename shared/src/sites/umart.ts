import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { priceAt } from './_helpers.ts';
import { cardSearch, q } from './_search.ts';

/**
 * Umart. Products are /product/<slug>-<id>. JSON-LD has price, stock and MPN; the
 * "Was: $599.0" market price is only in the page. The first `.goods_info` block
 * is the main product; later price blocks are "similar products".
 */
export const umart: Extractor = {
  id: 'umart',
  store: 'Umart',
  matches: (url) => hostIs(url, 'umart.com.au'),
  isProductUrl: (url) => /^\/product\/.+-\d+\/?$/.test(url.pathname),
  search: cardSearch({
    gtin: true, // a barcode search finds the product (checked 2026-12-04)
    url: (s) => `https://www.umart.com.au/search.php?cat_id=&keywords=${q(s)}`,
    cards: 'li.search_goods_list',
    title: '.goods_name',
    price: '.goods_price',
    isProductUrl: (url) => /^\/product\/.+-\d+\/?$/.test(url.pathname),
  }),
  extract(doc, url) {
    if (!/^\/product\/.+-\d+\/?$/.test(url.pathname)) return null;
    const info = doc.querySelector('#DT_G, .goods_info');
    return { isProduct: true, priceCents: priceAt(info, '.goods-price [itemprop="price"], .goods-price'), wasPriceCents: priceAt(info, '.was-price .market-price') };
  },
};
