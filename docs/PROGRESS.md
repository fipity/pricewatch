# Progress

## Phase 1: extractors and tests (done 2026-12-02)

**Feasibility check.** From the server, headless Chromium with the plain profile
(no stealth) got HTTP 200 and full product pages from all five stores:

| Store | Structured data | Notes |
|---|---|---|
| Amazon AU | none (no JSON-LD) | DOM extractor: buy-box price, RRP as was price, `#availability`, ASIN, model number |
| JB Hi-Fi | JSON-LD Product with GTIN, ticket price as strikethrough | Delivery/collect availability needs a postcode; stock is online availability from JSON-LD |
| The Good Guys | JSON-LD with GTIN and ticket ("was") price | DOM fallbacks via `data-testid` |
| Officeworks | JSON-LD with GTIN, MPN | JSON-LD says InStock even when the page says "Unavailable Online"; stock comes from the buy button |
| Bunnings | JSON-LD price, brand, item number; no availability | Stock is per store; "Add to Cart" = in stock online |

**Built.** `shared/`: extraction pipeline, generic chain, five site extractors,
`dist/extractor.js` IIFE bundle. Tools: `./dev.sh extract <url>`,
`./dev.sh capture <name> <url> [keep-selector]`, `tools/scrub-fixtures.mjs`.

**Tests.** 91 passing: 11 real-page fixtures (33 tests), carousel-button regression tests, 7 handmade generic
fixtures, unit tests for money/stock/URL matching, and a parity test that runs the
built bundle in Chromium on all 18 fixtures and compares it with happy-dom.

**Fixture hygiene.** Captures drop scripts (except JSON-LD), styles, nav/header/
footer, hidden inputs, query strings and tracking attributes. The scrubber replaces
the IP-guessed delivery suburb Amazon shows and removes chat-widget session ids.

**Stock from the main product only.** Bunnings and The Good Guys pages carry
"Add to Cart" buttons in carousels; the site extractors only read the main buy
button, and generic heuristics never decide stock on a page that has a site
extractor.

**Known limits.** Amazon prices are whoever holds the buy box (may be a
third-party seller). Variant pages report the default variant. Store/postcode
stock at JB Hi-Fi and Bunnings isn't visible to the server. Only Officeworks has a
real out-of-stock fixture; Amazon ("Currently unavailable"), JB Hi-Fi, The Good
Guys and Bunnings out-of-stock handling is written from their markup but untested
on a real out-of-stock page. Capture one with `./dev.sh capture` when you see one.

## Next: phase 2 (server API, database, scheduler)
