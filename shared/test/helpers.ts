import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { extract } from '../src/index.ts';

/** Load a saved fixture into a fresh happy-dom document at the page's original URL. */
export function loadFixture(name: string): { doc: Document; url: string } {
  const html = readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
  const url = html.match(/pricewatch fixture: (\S+)/)?.[1] ?? 'https://example.com/product';
  const window = new Window({ url, settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true, disableIframePageLoading: true } });
  window.document.write(html);
  return { doc: window.document as unknown as Document, url };
}

export const extractFixture = (name: string) => {
  const { doc, url } = loadFixture(name);
  return extract(doc, url);
};
