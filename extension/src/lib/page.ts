/** Read the product on a tab with the shared extractor (same code the server runs). */
export interface PageProduct {
  ok: boolean;
  error?: 'not_product' | 'price_not_found' | 'cant_read';
  message?: string;
  extractor?: string;
  store?: string;
  product?: {
    title?: string; priceCents?: number; wasPriceCents?: number; currency?: string; stock: 'in_stock' | 'out_of_stock' | 'unknown';
    imageUrl?: string; canonicalUrl?: string; gtin?: string; mpn?: string; brand?: string; sku?: string;
    seller?: string; shipsFrom?: string; availability?: string; marketplace?: boolean; memberPriceCents?: number;
  };
  url?: string;
}

export async function readTab(tabId: number): Promise<PageProduct> {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['extractor.js'] });
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({ result: (globalThis as any).Pricewatch.extract(document, location.href), url: location.href }),
    });
    const { result, url } = res!.result as { result: any; url: string };
    return { ...result, url };
  } catch (e) {
    const msg = (e as Error).message ?? '';
    return {
      ok: false, error: 'cant_read',
      message: /cannot be scripted|chrome:\/\/|extensions gallery|webstore|brave:\/\//i.test(msg)
        ? "Browser pages and the extension store can't be read. Open a product page in a normal tab."
        : `Couldn't read this page: ${msg}`,
    };
  }
}
