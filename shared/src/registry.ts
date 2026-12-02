import type { Extractor } from './types.ts';
import { amazonAu } from './sites/amazon-au.ts';
import { jbhifi } from './sites/jbhifi.ts';
import { goodGuys } from './sites/goodguys.ts';
import { officeworks } from './sites/officeworks.ts';
import { bunnings } from './sites/bunnings.ts';

/** Site-specific extractors. To add a site: write sites/<name>.ts and list it here. */
export const extractors: Extractor[] = [amazonAu, jbhifi, goodGuys, officeworks, bunnings];

export const extractorFor = (url: URL): Extractor | undefined => extractors.find((e) => e.matches(url));

/** "www.example.com.au" → "example.com.au", used as the store name for unknown sites. */
export function storeNameFor(url: URL): string {
  return extractorFor(url)?.store ?? url.hostname.replace(/^www\d?\./, '');
}

