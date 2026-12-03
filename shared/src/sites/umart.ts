import { hostIs } from '../dom.ts';
import type { Extractor } from '../types.ts';
import { priceAt } from './_helpers.ts';

/**
 * Umart. Products are /product/<slug>-<id>. JSON-LD has price, stock and MPN; the
 * "Was: $599.0" market price is only in the page. The first `.goods_info` block
 * is the main product; later price blocks are "similar products".
 */
export const umart: Extractor = {
  id: 'umart',
  store: 'Umart',
  matches: (url) => hostIs(url, 'umart.com.au'),
  extract(doc, url) {
    if (!/^\/product\/.+-\d+\/?$/.test(url.pathname)) return null;
    const info = doc.querySelector('#DT_G, .goods_info');
    return { isProduct: true, priceCents: priceAt(info, '.goods-price [itemprop="price"], .goods-price'), wasPriceCents: priceAt(info, '.was-price .market-price') };
  },
};
