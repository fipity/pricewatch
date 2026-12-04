import { clean } from '../dom.ts';
import { findDollarAmount, parsePriceCents } from '../money.ts';
import type { SearchResult, StoreSearch } from '../types.ts';

type Pick_ = string | ((card: Element) => string | null | undefined);

export interface CardSearchOptions {
  /** Search page for a query. */
  url: (query: string) => string;
  /** Result cards, in page order. */
  cards: string | ((doc: Document) => Element[]);
  /** The product link in a card; default: its first link that `isProductUrl` accepts. */
  link?: (card: Element, page: URL) => string | null | undefined;
  /** Product name; default: a link's title attribute, the image's alt text, or the longest product-link text. */
  title?: Pick_;
  /** Price shown on the card (the price you'd pay, not the "was" price). */
  price?: string | ((card: Element) => number | undefined);
  /** Model number shown on the card, when the store shows one. */
  mpn?: Pick_;
  /** Cards matching this are sponsored placements and are skipped. */
  sponsored?: string;
  /** Product-URL test used to pick the card's link (the extractor's `isProductUrl`). */
  isProductUrl: (url: URL) => boolean;
  /** The store's search finds products by barcode (checked live, not assumed). */
  gtin?: boolean;
}

const pick = (card: Element, p: Pick_ | undefined) =>
  p === undefined ? undefined : typeof p === 'function' ? clean(p(card) ?? '') : clean(card.querySelector(p)?.textContent);

const priceIn = (card: Element, p: CardSearchOptions['price']) => {
  if (!p) return undefined;
  if (typeof p === 'function') return p(card);
  const t = clean(card.querySelector(p)?.textContent);
  return t ? (findDollarAmount(t) ?? parsePriceCents(t)) : undefined;
};

/** Search for stores whose results are a grid of cards: one per product. */
export function cardSearch(o: CardSearchOptions): StoreSearch {
  return {
    url: o.url,
    gtin: o.gtin,
    cardSelector: typeof o.cards === 'string' ? o.cards : undefined,
    results(doc, page) {
      const cards = typeof o.cards === 'function' ? o.cards(doc) : [...doc.querySelectorAll(o.cards)];
      const out: SearchResult[] = [];
      for (const card of cards) {
        if (o.sponsored && card.querySelector(o.sponsored)) continue;
        const links = [...card.querySelectorAll('a[href]')].filter((a) => {
          try { return o.isProductUrl(new URL(a.getAttribute('href')!, page)); } catch { return false; }
        });
        const href = o.link ? o.link(card, page) : links[0]?.getAttribute('href');
        if (!href) continue;
        const title = pick(card, o.title)
          || clean(links.find((a) => a.getAttribute('title'))?.getAttribute('title')).replace(/^More information on /i, '')
          || clean(card.querySelector('img[alt]')?.getAttribute('alt'))
          || links.map((a) => clean(a.textContent)).sort((a, b) => b.length - a.length)[0]
          || '';
        out.push({ url: href, title, priceCents: priceIn(card, o.price), mpn: pick(card, o.mpn) || undefined });
      }
      return out;
    },
  };
}

/** Query string value: spaces as %20. */
export const q = (s: string) => encodeURIComponent(s);
