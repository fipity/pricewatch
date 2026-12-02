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

## Phase 2: server API, database and scheduler (done 2026-12-02)

**Built.** `server/`: Fastify API with API-key auth (Bearer or `X-API-Key`,
compared in constant time), SQLite schema (groups, items, price_history,
checks, alert_log, settings) with migrations, Playwright checker that injects
`shared/dist/extractor.js`, scheduler, Dockerfile and a Compose skeleton.

**API.** `GET /api/health` (open), `GET /api/status`, items CRUD
(`/api/items`, `/api/items/:id`), `GET /api/items/:id/history?days=30|60|120|all`,
`GET /api/items/:id/checks`, `POST /api/items/:id/check` (check now),
`POST /api/items/:id/split`, groups (`GET /api/groups`, `GET|PATCH /api/groups/:id`,
`POST /api/groups/:id/merge`, `GET /api/groups/:id/history`).

**Behaviour.**
- Every item belongs to a group (a new one unless `groupId` is given).
- What the extension saw when adding is stored as history with
  `source: extension`; the first server check sets the baseline.
- History rows only on a price or stock change; every attempt goes in `checks`.
- An out-of-stock page with no price counts as a successful check.
- Failures retry after 30 s and 2 min, then count once towards `fail_streak`;
  the third failed check in a row raises `becameBroken` (alert sent in phase 3).
- Scheduler: concurrency 1, one check per domain at a time, ≥ 60 s + up to 50%
  jitter between hits on a domain, next check 6 h ± 30 min. Chromium starts
  on demand and closes after an idle minute (container ~128 MB idle).
- URLs are normalised: hash and tracking parameters dropped, Amazon shortened to
  `/dp/<ASIN>`; adding the same page twice returns 409.

**Live check from the container (2026-12-02).** JB Hi-Fi, Officeworks,
Bunnings and Amazon read correctly on the first scheduled check; a 404 URL went
through both retries and ended with `fail_streak` 1.

**Tests.** Server: 26 (recording rules, scheduler limits, API, and the checker
in real Chromium against fixtures plus 403, challenge, 404, unreachable).

**POSTCODE (not wired up; needs a decision).** Every store already geolocates
the server by IP to Melbourne. Officeworks re-applies the IP location on each
load even with postcode cookies preset; the Bunnings store lookup API is behind a
Cloudflare challenge for automated browsers; JB Hi-Fi and The Good Guys only
take a postcode through their page UI. The extractors also read online
availability, not per-store stock. `POSTCODE` is parsed from `.env` but unused
(startup logs a warning; `/api/status` reports `postcodeUsed: false`).

One workable route found: Officeworks' own API
`/catalogue-app/api/availabilities/store/<storeId>/postcode/<postcode>?partNumbers=<SKU>`
returns delivery stock to that postcode and Click & Collect stock at that store,
and `/catalogue-app/api/stores` lists stores by state.

## Next: phase 3 (ntfy alerts)
