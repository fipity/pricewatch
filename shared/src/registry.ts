import type { Extractor } from './types.ts';
import { browseOnlyStore } from './urls.ts';
import { amazonAu } from './sites/amazon-au.ts';
import { jbhifi } from './sites/jbhifi.ts';
import { goodGuys } from './sites/goodguys.ts';
import { officeworks } from './sites/officeworks.ts';
import { bunnings } from './sites/bunnings.ts';
import { scorptec } from './sites/scorptec.ts';
import { centreCom } from './sites/centrecom.ts';
import { mwave } from './sites/mwave.ts';
import { ple } from './sites/ple.ts';
import { umart } from './sites/umart.ts';
import { appliancesOnline } from './sites/appliancesonline.ts';
import { myer } from './sites/myer.ts';
import { target } from './sites/target.ts';
import { costco } from './sites/costco.ts';
import { bcf, rebel, supercheap } from './sites/superretail.ts';
import { anaconda } from './sites/anaconda.ts';
import { chemistWarehouse } from './sites/chemistwarehouse.ts';
import { priceline } from './sites/priceline.ts';
import { petbarn } from './sites/petbarn.ts';
import { kathmandu } from './sites/kathmandu.ts';
import { macpac } from './sites/macpac.ts';
import { repco } from './sites/repco.ts';
import { autobarn } from './sites/autobarn.ts';
import { sydneyTools } from './sites/sydneytools.ts';
import { spotlight } from './sites/spotlight.ts';
import { ikea } from './sites/ikea.ts';
import { davidJones } from './sites/davidjones.ts';
import { msy } from './sites/msy.ts';
import { cameraHouse } from './sites/camerahouse.ts';
import { teds } from './sites/teds.ts';

/** Site-specific extractors. To add a site: write sites/<name>.ts and list it here. */
export const extractors: Extractor[] = [
  amazonAu, jbhifi, goodGuys, officeworks, bunnings,
  scorptec, centreCom, mwave, ple, umart,
  appliancesOnline, myer, target, costco,
  bcf, rebel, supercheap, anaconda,
  chemistWarehouse, priceline, petbarn,
  kathmandu, macpac, repco, autobarn,
  sydneyTools, spotlight, ikea, davidJones,
  msy, cameraHouse, teds,
];

export const extractorFor = (url: URL): Extractor | undefined => extractors.find((e) => e.matches(url));

/** "www.example.com.au" → "example.com.au", used as the store name for unknown sites. */
export function storeNameFor(url: URL): string {
  return extractorFor(url)?.store ?? browseOnlyStore(url.hostname)?.store ?? url.hostname.replace(/^www\d?\./, '');
}

