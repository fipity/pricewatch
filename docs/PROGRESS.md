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

**Location.** Dropped by decision (2026-12-02). Every store geolocates the
server by IP; Officeworks re-applies that on each load, the Bunnings store API is
behind a Cloudflare challenge, and JB Hi-Fi / The Good Guys need their page UI.
Stock is what the product page reports.

## Phase 3: ntfy alerts (done 2026-12-02)

**Built.** `server/src/alerts.ts` (rules, ntfy JSON publisher, dedupe, retry),
ntfy `v2.38.3` in Compose (auth off, 72 h message cache, bound like pricewatch),
migration 2 (alert delivery attempts), endpoints `GET /api/alerts`,
`POST /api/alerts/test`, and `POST /api/debug/simulate` (only with `DEBUG=1`).

**Rules.**
- First server check = baseline, no alert.
- Any drop vs the last known price → normal priority (3), tag
  `chart_with_downwards_trend`, if the item has "alert on any drop".
- Drop ≥ threshold (item's, else `DEFAULT_DROP_THRESHOLD`) measured from the
  reference price → high priority (4), tag `money_with_wings`, instead of the
  normal one. The reference is the price at the last big-drop alert (or the
  baseline) and moves up when the price rises above it.
- out_of_stock → in_stock → "Back in stock" (tag `package`).
- Third failed check in a row → one "Check failing" alert (tag `warning`);
  re-arms after a successful check.
- Every alert: old → new price, % change, store, tap opens the product.
- Dedupe key = item + kind + value + the price_history row that caused it, unique
  in `alert_log`; undelivered alerts retry every 5 min (5 tries, 24 h).

**End-to-end (2026-12-02).** A curl subscriber on the topic received the test
alert, a drop, a big drop (with "Down 20% from $199"), and a combined drop +
back-in-stock, each with the right priority, tags and click URL; a repeated
price and an out-of-stock change sent nothing.

**Tests.** Server: 43 (17 alert-rule tests, alert API, simulate).

## Phase 4: extension (done 2026-12-02)

**Built.** `extension/`: MV3, plain Vite multi-page (popup, options, history),
Chart.js bundled, fixed extension ID via the manifest `key`
(`ploodebgkbdjiallbcdflmimehohfbdj`), permissions `activeTab`, `scripting`,
`storage`, server origin requested at Save through `optional_host_permissions`.
Server: `GET /api/items?spark=<days>` for popup sparklines.

**Popup (400 px).** Track this page → reads the tab with `extractor.js` → confirm
form (name, price, was, stock, store, URL, alert settings) → POST. Says "Tracked"
when the current page is already tracked. List with image, price, was price,
stock, store, failing-check warning and a stepped SVG sparkline (opens the
history tab). Row expands to settings (any drop, threshold %, back in stock),
Check now, History, Open page, Delete (two clicks). Error states: not set up,
needs permission, server unreachable, wrong API key, not a product page, price
not found, page can't be read (browser pages).

**Options.** Server address (scheme added if missing), API key (show/hide),
Save (asks for host permission), Test connection, Send a test alert.

**History page.** One line per store on a shared daily grid, `stepped: 'before'`
(a change on day X steps at X), `pointRadius: 0`, out-of-stock = gap
(`spanGaps: false`). Crosshair + tooltip (date, every store's price cheapest
first, footer "Cheapest: <store> (save $X vs dearest)"). HTML legend toggles
stores via `setDatasetVisibility` (colours stay fixed). Range 30/60/120/all.
Summary: lowest now and where, lowest in range. Validated colourblind-safe
8-colour palette (light and dark steps) in fixed order, dash patterns on every
second store, store names at line ends (≤ 4 stores), price-changes table.

**Gotchas found.** Chromium's built-in extension-page style sets
`body { font-size: 75%; font-family: system-ui }`; base.css resets body font.
`<input type=url>` blocks submitting an address without `http://`; uses a text
input. The Playwright image's `system-ui` is a CJK font; screenshots are only
representative with the reset above.

**Tests.** Extension e2e (6): the built extension in Chromium against a real
server on an in-memory DB with saved shop pages: options (wrong key, save, test),
track flow end to end, not-product and price-not-found, item settings / check
now / delete, unreachable and not-configured, history chart (summary, legend,
tooltip contents and order, out-of-stock gap, range, dark mode). Screenshots in
`extension/test/.shots/` (gitignored).

## Phase 5: product groups (done 2026-12-02)

**Matching** (`server/src/match.ts`, `POST /api/groups/suggest`): for a listing
being added, suggest existing products by
1. GTIN/EAN (leading zeros ignored, so UPC-A = EAN-13),
2. model number (case/punctuation ignored; also found inside another
   listing's title, either way round),
3. title similarity: token Dice score, digit-bearing tokens count double,
   threshold 0.55. Conflicting sizes or capacities (55" vs 65", 2Ah vs 4Ah)
   score 0, and different barcodes on both sides veto a title match.
A listing never matches via its own URL. Joining a group fills the group's
missing GTIN/model number.

**Popup.** Track this page shows "Same product as one you track?" with the
suggestions; a barcode or model-number match is preselected, a name-only match
must be picked, "No, a new product" skips. Products with several stores show
as one card: "from $X at <store> · N stores", store rows cheapest first with
the cheapest highlighted (green bar + badge), each opening the listing's
settings. Product card: rename, merge with another product, history. Listing:
"Same product as…" / "Move to another product…" and "Separate".

**Tests.** `server/test/match.test.ts` (normalising, similarity, suggestions),
suggest API test, extension e2e for the whole grouping flow.

## Phase 6: Compose and README (done 2026-12-02)

README rewritten as the full guide: features, server setup, network access
(BIND_ADDR table, DHCP reservation, `tailscale serve` pointed at BIND_ADDR),
ntfy Android setup (exact topic, instant delivery, battery optimisation),
loading the extension in Brave (build + rsync or release zip, options,
permissions), day-to-day commands, backup/restore, troubleshooting, adding a
store extractor, the politeness note. Screenshots from the e2e tests in
`docs/screenshots/`. `scripts/backup.sh` makes a consistent copy of the live
DB with `node:sqlite`'s backup API (tested; integrity_check ok).

All six phases are done.

# Round 2

## Phase 7: more stores (done 2026-12-03)

**Feasibility.** Probed 22 Australian stores from the server with the normal
profile. Blocked: Harvey Norman (Incapsula page), Kogan and Dick Smith (403),
eBay AU (403), Catch (captcha), Big W (HTTP/2 reset), Bing Lee (403 on product
pages), Kmart (429 bot page even on one cold request). These are listed in the
README; no workaround, per the politeness rules.

**Built.** 13 site extractors the user picked (`shared/src/sites/`): Scorptec,
Centre Com, Mwave, PLE, Umart, Appliances Online, Myer, Target, Costco, Anaconda,
and BCF / Rebel / Supercheap Auto (one Super Retail Group factory,
`superretail.ts`). Small shared helpers in `sites/_helpers.ts`. 16 new fixtures.

- A site extractor can now return `{ isProduct: false }` to say "definitely not
  a product page"; `extract()` then returns `not_product` without running the
  generic chain. Scorptec uses it for `/product/<cat>/<sub>` listings and bundle
  pages, which the heuristics read as a $79 "product" (the listing's "Add to
  cart" grid). Extractor VERSION is now 2.
- Was-price / RRP from the page: Centre Com ("Don't Pay $349"), Umart ("Was:
  $599.0"), Appliances Online ("off RRP of $549"), Costco (Online Price vs Your
  Price). BCF, Rebel and Supercheap Auto carry it in JSON-LD.
- Stock: JSON-LD wherever the store publishes availability; only Costco (no
  JSON-LD) and Anaconda (microdata without availability) read the main buy
  button. A button-text override on JSON-LD stores would call a disabled
  "Add to cart" in stock.
- Member/club prices (Rebel member, Anaconda CLUB) are ignored: the price tracked
  is the one everyone pays.
- Image URLs are upgraded to https on https pages (Costco's og:image is http).

**Scrubbing.** These stores show a location picked from the server's IP: a
"your store" (BCF, Rebel, Supercheap: `my-store-name`), Target's header location
buttons, Appliances Online's delivery suburb/postcode. `tools/scrub.mjs` now
collects those place names and replaces every occurrence (and the store-page
slug) with Sydney placeholders. All fixtures were grepped for the real suburb,
postcode and nearby store names before committing.

`tools/capture-fixture.mjs`: removing elements tolerates pages that mutate
mid-capture (Supercheap Auto threw `NotFoundError`).

**Tests.** 159 shared (each new fixture also runs in Chromium for parity),
53 server, 7 extension; typecheck clean. Live check after the build: Scorptec
listing → `not_product`; Costco, Centre Com, Anaconda match the fixtures.

**Known limits.**
- Was-price markup not yet seen on a real sale page for Scorptec, Mwave, PLE,
  Myer, Target and Anaconda (no discounted product found on 2026-12-03). Mwave
  reads the standard Shopify `.price--on-sale .price-item--regular`; the others
  rely on JSON-LD. Capture a sale page when you see one.
- Out-of-stock pages for the new stores are untested, like round 1's.
- Myer: price is the default variant's (JSON-LD has one offer).
- Umart's "have Umart build it" service page is a real buyable listing, so it
  is tracked like a product.

## Phase 8: target price alerts (done 2026-12-03)

**Built.** Migration 3: `items.target_price_cents` (NULL = off) and
`items.target_alerted` (1 once the current under-target stretch has been
alerted). API: `settings.targetPriceCents` on add and PATCH (integer cents ≥ 1,
or null to clear); item responses include it. Alert kind `target`, high
priority, tag 🎯 (`dart`), "At your target price: <title>" / "$X at <store>
(your target: $Y)".

Rules (`decideAlerts`, pure, plus `Alerter.onTargetSet`):
- Price ≤ target and not out of stock, not yet alerted → alert, set the flag.
- Price > target → clear the flag (re-arm). A hidden price (out-of-stock page)
  changes nothing.
- Out of stock under the target: nothing until it's in stock again; then one
  target alert with a "Back in stock" line.
- The baseline (first server) check alerts too if it's already under.
- One check that is also a drop/big drop/back in stock sends only the target
  alert, with "Was $200 → $180 (−10%)" / "Back in stock" lines in it; the
  big-drop reference price still moves.
- Setting a different target resets the flag (re-saving the same value
  doesn't); if the last server-checked
  price is already under it and the item is in stock, the alert goes out at
  once (PATCH → `onTargetSet`). Before the first server check, the baseline
  decides.

Extension: "Alert at or below (target) $" field in the Track form and in each
listing's settings (empty = none); list rows show "Target $X", or a green
"At target $X" when the current price is at or under it and it's not out of
stock (also on store rows inside multi-store cards, from phase 9).

**Tests.** 8 new alert tests (crossing, exact target, re-arm, baseline, merge,
out of stock, set-time alert, set while out of stock), 1 API test (add with
target, PATCH alerts at once, no re-send on other settings or the same target,
clear, 400s), e2e
(target on the Track form and in settings, badge). 159 shared, 62 server,
7 extension; typecheck clean. Live DB migrated to v3 after a backup.

## Phase 9: sale-pattern history (done 2026-12-03)

**Built.** `server/src/stats.ts`: `priceStats(history, lastOkAt)`, pure.
- Segments from the change-only `price_history` (server rows): each price lasts
  until the next row, the last until `last_ok_at` (not now, so a listing whose
  checks are failing isn't stretched). Out-of-stock rows and hidden prices are
  left out (nobody could buy at those prices).
- Windows 30 / 90 / 365 / all: low (and when it last applied), high, typical =
  time-weighted median; `complete` only when the whole window was tracked.
- Current price, the start of its unbroken stretch (stock-only changes don't
  break it), days at it, and when it was last this low (null = never before).
- `note`: strictly lower beats "matches"; lower than everything →
  "Lowest since tracking began (N days)" (or "Lowest in over a year" past 365);
  otherwise the longest fully tracked window, "Lowest in 90 days"; then
  "Matches the 30-day low". Nothing with under a day of history or nothing to
  compare with.
- `statsLine` summary: the longest complete window (else since tracking began).

API: `GET /api/items/:id/stats`, `stats` on `/api/items?stats=1` and on each
`/api/groups/:id/history` series. Alerts: the note is added to drop, big-drop
and target alerts (Alerter reads history only when a check changed it, so
`decideAlerts` stays pure).

Extension: popup listing details show the note (green) and summary; the
history page has a "Price patterns" section, one card per store, with only
fully tracked windows. Saving a setting in the popup no longer drops the
item's spark/stats (the PATCH response has neither).

**Also fixed.**
- Store names: a listing added while its store had no extractor (or from an
  old extension) is named after its domain. A check by the store's own
  extractor now replaces a domain-style name (never a name the user chose).
  Repaired the two live listings added during phase 7 testing.
- Scorptec sale price: `.product-last-price` ("109 / 12 / 97") is the
  was-price; new fixture `scorptec-sale-oos` (also the first out-of-stock
  fixture for a round-2 store: JSON-LD OutOfStock).

**Tests.** stats.test.ts (16: time weighting, clipping, out of stock, stretch,
last good check, every note case incl. never claiming an untracked window),
alert note test, store-name repair test, popup stats e2e, history stats e2e.
163 shared, 80 server, 8 extension; typecheck clean.

**Note.** Live listings have ~1.5 days of history, so notes and 30-day
windows will start appearing over the coming days and weeks.

## Phase 10: web dashboard (done 2026-12-03)

**Built.**
- `web/`: a Vite dashboard served by the server at `/` (from `web/dist`, via
  `@fastify/static`, only when it has been built). Hash-routed: Products,
  Add, Alerts, plus a sign-in screen. The API key is entered once and kept
  in localStorage (`pricewatch.apiKey`); Sign out clears it, and a 401 sends
  you back to sign in.
- Reuse: `extension/src/lib` is now the shared UI library. `api.ts` takes an
  `ApiSource` (the extension's chrome storage, or the dashboard's
  localStorage with a same-origin base URL); the popup's display helpers
  moved to `lib/bits.ts`; `/history.html` is the extension's history page
  with a "← All products" link.
- Products: group cards with stores cheapest first, price, was price, stock,
  target and cheapest badges, the stats note, sparkline → history. A store's
  details: any-drop / threshold / back-in-stock / target settings, the
  stats summary, last and next check, Check now, History, Open page,
  Pause/Resume, Delete (tap twice).
- Add by URL: `POST /api/extract {url}` normalises the URL, returns the
  tracked item if it (or the page's canonical URL) is already tracked,
  otherwise loads the page in the server's browser, queued behind and
  spaced like scheduled checks for that store, and returns what the
  extractor found. Nothing is saved until the user confirms (same form as
  the popup: name, alerts, target, group suggestion).
- Alerts: the last 100 with delivery status; test button.
- Headers on dashboard pages: CSP `default-src 'self'` with no inline
  scripts or styles, `frame-ancestors 'none'`, `no-referrer`, `nosniff`.
  `/api` is unchanged (key required).
- Docker: the build stage builds `web/` (with `extension/src`), the image
  carries `web/dist`; `.dockerignore` lets `extension/src` through.

**Tests.** Server: extract (normalising, nothing saved, already tracked by
URL and canonical URL, blocked → status, bad URL, no key), static serving
and headers, no dashboard → 404. Web e2e (Chromium, real server, fake
store pages) at 390×844 and 1200×900: wrong key, sign in, blocked store,
add with target, check now, raise target → hit badge and alert, pause,
history and back, search, delete, multi-store stats, alerts, dark mode,
sign out; any console error (CSP included) fails. 163 shared, 85 server,
8 extension, 3 web; typecheck clean.

**Checked live.** LAN and tailnet: `/` and `/history.html` 200 with the
CSP, `/api/items` 401 without the key; signed in on a phone-sized browser,
all products listed with images, Add read a Umart page (price, was price,
stock), no console errors.

**Follow-up (2026-12-03): merge and move on the dashboard.** Asked for after
the user noticed every graph had one store: all live products were tracked
at a single store. Product card "Edit product": rename, merge another
product into this one. Store details: "Same product as…" (lone store) /
"Move to another product…" with a confirm button, and Separate. Same
endpoints as the popup. Products tab count is now products, not listings;
long product names no longer widen the details panel on a phone (e2e
checks the page is no wider than 390 px). 4 web e2e tests.

**Follow-up (2026-12-03): combined chart.** The history page has a compare
mode, `/history.html?compare=1,5,7`: several products' listings on one
chart (labelled "Product · Store" when a product has several stores), with
the same legend, ranges, tooltip, table and price-pattern cards. A
Price / % change switch (`&scale=pct`) plots each line relative to its first
price in the range, for products at very different prices. End-of-line
labels and the "cheapest" tooltip footer are off in compare mode. Dashboard
Compare tab: tick products (capped at 8 lines, the palette size), selection
kept in localStorage; the chart's back link returns to it. 5 web e2e tests.

# Round 3

## Phase 11: store search (done 2026-12-04)

**Built.**
- `Extractor.isProductUrl(url)`: the shape of each store's product URLs
  (the same rules the extractors already used to decide "is this a product").
  Centre Com and The Good Guys had no URL rule; they got a slug-shaped one,
  used only to filter search results.
- `Extractor.search` and `search(doc, url)` (in the bundle as
  `Pricewatch.search`): read a store's search results page in the browser.
  If the search went straight to a product page (Scorptec and Anaconda do
  that for an exact name), the result is that product, read by the normal
  extractor (with its GTIN/MPN). Otherwise the store's reader returns cards;
  `search` keeps only the store's product URLs, strips query strings,
  de-duplicates, skips untitled cards and keeps the top 10.
- `sites/_search.ts` `cardSearch({ url, cards, title, price, mpn, link,
  sponsored })`: one factory for every store. Title falls back to a link's
  title, the image alt, then the longest link text.
- 17 of 18 stores searchable. Real search URLs found by typing into each
  store's search box: Scorptec `/search?q=` (Unbxd; `/search/go?w=` draws
  nothing), Centre Com `/?q=`, Umart `/search.php?keywords=`, The Good Guys
  `/search?q=` (`searchTerm` is ignored), Appliances Online
  `/search/<words>/`. Amazon skips sponsored cards and links to `/dp/<ASIN>`;
  Myer joins brand and name; Anaconda reads "FULL PRICE" (not the club
  price); PLE also gives the model number.
- Not searchable: Mwave (its results page draws no results for the server;
  its Shopify suggest endpoint answered a model number with an unrelated
  product, then stopped returning JSON, so it was left alone).
- Tools: `./dev.sh search <store> "<query>" [--save <name>]` runs a live
  search (scrolling so lazy prices render) and saves a trimmed fixture.
  Trimming moved to `tools/trim.mjs`, shared with `capture`, with fixes found
  on the way: keep a header/nav that holds the results (Centre Com's search
  is an overlay in the header), keep a card's own footer, and turn links
  nested in links into spans (re-parsing nested links moved card prices out
  of their cards at Appliances Online and Anaconda). More `data-*`
  attributes kept (search readers select on them).

**Tests.** `search.test.ts`: every searchable store has a fixture, result
count and first result (title, price, URL) per store, all results are the
store's own clean unique product URLs, Amazon sponsored skipping, landing on
a product page (Scorptec, PLE), a category page has no results, Mwave and
generic sites are "not searchable", product-URL rules. Chromium parity for
`search()` on all 19 pages. 239 shared, 85 server, 8 extension, 5 web.

**Privacy.** Search fixtures scanned by pattern (state + postcode, "your
store", "nearest", "deliver to", lat/long, local suburb names): nothing.

**Not yet.** Nothing calls search on the server; finding other stores for a
product (query building, matching, the dashboard) is phase 12.

## Phase 12: find at other stores (done 2026-12-04)

**Built.**
- `server/src/find.ts` (pure): store sections (PC and tech, electronics and
  home, outdoor and sport, general), default ticks (every searchable store
  minus the ones unticked last time, minus the ones the product is already
  at), the product profile (barcodes, model numbers, brand, cheapest in-stock
  price), queries (model number, then barcode where the store's search takes
  one, then a cleaned title: text before " - ", no brackets or colours, brand
  first, 7 words), scoring and judging, the alert text.
- Matching: `scoreCandidate` reuses `match.ts` (barcode 1, model number 0.95
  in either field or title, else name similarity). `nameSimilarity` is the old
  `titleSimilarity` without its size veto, so variants are flagged instead of
  hidden. Results scoring 0.45+ are opened (2 per query, 3 per store at most).
  Strong = same barcode or model number. Possible = similar name (0.55+) and
  same brand (first word of the brand, or ours in their title). A different
  barcode on both sides rules out a name match. Flags: price over 2.5x or
  under 0.4x the product's price, variant (size/capacity/colour), not_new
  (ex-demo, refurbished, renewed, used, open box), unconfirmed (page wouldn't
  open, so it's the search card's word).
- Barcode search: added `search.gtin` only where one live search with a real
  barcode found the product: JB Hi-Fi, Officeworks, Umart. Good Guys, Amazon,
  Myer, Target, Costco, Appliances Online, Centre Com (which sells the
  product), Scorptec and PLE found nothing; left off.
- `searchUrl` (checker): loads a search page the way `tools/search-store.mjs`
  was checked (network idle, settle, scroll through, read; one more read 4 s
  later if empty), `looksBlocked` for blocks, and a full extraction when the
  search jumped to a product page (no second load needed).
- `server/src/finder.ts`: the background job. One find at a time (a second
  queues; a second one for the same product returns the first). Stores are
  visited round robin, one page load at a time, through
  `Scheduler.tryAcquire(domain)`: within CHECK_CONCURRENCY, nothing else on
  that domain, its gap since the last hit, and no slot while a scheduled
  check is due and could start. Per store: search with the next query, open
  the best results, keep matches; no match moves on to the next query. A
  blocked or failed search ends that store. Restart: running finds go back to
  queued and stores already finished are kept. Cancel. Deleting or merging
  the product deletes its finds (cascade).
- Migration 4: `find_runs`, `find_stores`, `find_results` (what the page
  said, so tracking needs no new load). `settings.find.off` remembers stores
  left unticked.
- API: `GET/POST /api/groups/:id/find` (choices + latest; start, 202),
  `GET /api/finds/:id`, `POST /api/finds/:id/cancel`,
  `POST /api/finds/:id/track {resultIds}` (adds listings to the product with
  default alert settings, first price as an unalerted history point; already
  tracked pages skipped). Groups carry `lastFind {id, status, found}`.
- Alert kind `found` (normal priority, dedupe `find:<run>`): "At 3 other
  stores, cheapest $X at Y" (cheapest among unflagged listings, same barcode
  or model number first), how many are exact, stores that couldn't be
  searched. ntfy button "Open results". Tap link `PUBLIC_URL/#/find/<id>`
  only when the new optional `PUBLIC_URL` is set.
- Dashboard: "Find at other stores" on each product card (then "Searching
  other stores…" / "Found at other stores (n)"), store picker with section
  tick-all, results page polling every 3 s (progress bar, tick boxes, match
  badge, flags, Open page, per-store status, Stop searching), Track ticked.
  Alerts tab links found alerts to the results. Popup: the same button opens
  the dashboard page.

**Found on the way.** The job loop never started after a restart: with
nothing to do at boot, the async loop finished (and cleared its handle)
before the handle was assigned, so `kick()` thought it was still running.
Now the handle is cleared in `.finally()`, with a regression test.

**Live check (2026-12-04).** Samsung S70H monitor (tracked at Centre Com) at
Scorptec, Umart, PLE, JB Hi-Fi, Officeworks: 16 page loads, 9.5 minutes.
Scorptec's model-number search opened the product page (same barcode);
Umart and PLE same model number; PLE's ex-demo unit and Umart's 32" model as
possible (the 32" flagged as a variant); JB's S8 monitors opened and turned
down; Officeworks nothing. Alert delivered with the tap link. It showed two
fixes, both made: the ex-demo unit was the alert's "cheapest" (now flagged
not_new and left out of "cheapest"), and "a few minutes" was optimistic (a
store needing 6 loads waits a minute between each; the UI now says about
10 minutes for a handful of stores; with all stores ticked, up to half an hour). The product card's
"Found at other stores (n)" counts stores, like the alert.

**Tests.** `find.test.ts` (sections, defaults, queries, scoring, brands,
variants, flags, alert text), `finder.test.ts` with fake store pages (full
run, query fallback, landed-on-product, unconfirmed, already tracked,
queueing, cancel, restart, delete mid-find, tracking, remembered choices),
scheduler slots, API flow, Chromium `searchUrl` against the saved Officeworks
results page, a redirect-to-product and a block, web e2e (picker, sections,
results, track, card link). 239 shared, 119 server, 8 extension, 6 web.

**Not yet.** No re-searching on a schedule. Results from a find before the
not_new flag existed keep their old flags (search again to refresh).

### Follow-up: time estimate (2026-12-04)

The store picker shows "Estimated time: about N minutes" for the stores
ticked, and the progress page "· about N minutes left". `estimateSeconds` in
`find.ts`: each unfinished store needs about (its queries + 2) page loads,
minus what it has done; the answer is the longer of all loads in a row
(20 s each, per CHECK_CONCURRENCY) or the busiest store's loads with its
gaps between (DOMAIN_GAP_SECONDS x 1.25 for the jitter). The live 5-store run
(9.5 min) comes out at about 8 min. `GET /api/groups/:id/find` returns
`timing` and each store's expected `loads`, so the dashboard estimates before
starting with the same formula; finds carry `etaSeconds` while queued or
running.

## Phase 13: watchdog and automatic backups (done 2026-12-04)

**Built.**
- `server/src/watchdog.ts`: looks every 15 minutes (ticked each minute
  from index.ts) and right before a "broken" alert would go out. Unwell when
  any of: Chromium's last launch failed (`BrowserPool.health()`, cleared by
  a later launch); no ok check for 12 h while unpaused listings are due (not
  in the first hour after a start, not with SCHEDULER=off); at least 80 % of
  the last 6 h's checks failed, at 3+ stores (domains), with at least 5
  checks. One high-priority "pricewatch is unwell" alert (dedupe
  `unwell:<since>`); state kept in `settings.watchdog`, so it survives
  restarts. Well again when no problem remains judged on checks since it
  became unwell (the bad hours still in the 6 h window don't count) and ok
  checks came from min(3, stores tracked) stores: "pricewatch is working
  again" (normal priority).
- Held broken alerts: `Alerter.setHoldBroken(() => watchdog.holdBroken())`.
  A held alert leaves `broken_alerted` at 0, so a listing that still fails
  once pricewatch is well sends its own alert at its next failed check.
- `server/src/backups.ts`: once a day at BACKUP_TIME (03:30) in
  BACKUP_TIMEZONE (Australia/Sydney), or the first minute after it that the
  server runs that day. node:sqlite `backup()` to a `.partial` file, switched
  to journal_mode DELETE (the copy inherits WAL, which left -wal/-shm files
  beside every backup once opened; found by a test), `quick_check`, mode
  640, renamed to `pricewatch-auto-YYYYMMDD-HHMMSS.db`. Keeps the newest
  BACKUP_KEEP (14; 0 = off) automatic copies; manual `pricewatch-*.db` from
  scripts/backup.sh are never rotated. One attempt a day; a failure alerts
  (high, dedupe `backup:<local date>`) with the reason (unwritable folder:
  "chmod 2775 backups"; the write check runs first because SQLite only says
  "unable to open database file") and the last good backup. Any successful
  backup, including "Back up now", counts as the day's. The last backup
  falls back to the newest file in the folder (after a restore the database
  doesn't know it).
- Compose: `./backups:/backups` and `group_add: ${BACKUP_GID:-1000}`; the
  server (uid 1001) writes through your group, the folder is `chmod 2775`
  so backups get your group.
- `scripts/restore.sh <file>`: stop, quick_check the backup, keep the
  current DB as `/data/pricewatch.db.before-restore`, remove the old -wal/-shm,
  copy in as the server's user (a `docker compose cp` file is root's, which
  the server can't open), start.
- API: `/api/status` has `health` and `backup` (last, error, nextAt, keep);
  `POST /api/backups` backs up now. Alert kinds `unwell`, `recovered`,
  `backup_failed`; ntfy's button says "Open pricewatch" for alerts not about
  one listing.
- Dashboard: a red banner on every page while unwell (since when, why, that
  listing alerts are held); a yellow one if the last backup failed. Alerts
  tab: a Server panel (checker state, last backup with size and file, next
  backup, Back up now).

**Live (2026-12-04).** Deployed after a manual backup; the first automatic
backup ran a minute after start (already past 03:30 Sydney with none that
day), 1001:xavier 640, single file. `restore.sh` tried with it: same 12
items, file owned by the server's user, WAL back on. Health: well. Next
backup 03:30.

**Tests.** `backups.test.ts` (DST-aware 03:30, once a day, catch-up, by
hand counts, a single working file that reopens in WAL, rotation keeping
manual copies, unwritable/missing folder, off, folder fallback),
`watchdog.test.ts` with a fake clock (quiet, 80 % at 3+ stores, one store
isn't the server, recovery rules, still failing, stale with its
exceptions, Chromium, 15-minute ticks, held broken alerts and their later
release, a normal broken alert), API status and back up now, web e2e
(banner, Server panel, Back up now). 239 shared, 142 server, 8 extension,
7 web.

## Phase 14: home-screen app (done 2026-12-04)

**Built.**
- `web/public/manifest.webmanifest`: id and start_url `/`, scope `/`,
  display standalone, background and theme colour `#f5f6f8` (the header),
  icons 192 and 512 (any), 512 maskable, and the SVG. Served as
  `application/manifest+json` (@fastify/static knows the type), open like the
  page itself, under the same CSP (`default-src 'self'` covers the manifest).
- Icons rendered from `icon.svg` by `tools/icons.mjs` in the dev image's
  Chromium (no new dependency): rounded 192/512 on transparent; maskable 512
  full-bleed with the tag at 0.8 scale, inside the 80 % safe circle;
  `apple-touch-icon.png` 180 full-bleed, no transparency. Committed.
- Both pages (dashboard, history): manifest link, `theme-color` for light
  (`#f5f6f8`) and dark (`#222326`), `apple-touch-icon`,
  `apple-mobile-web-app-title`.
- No service worker, as planned: offline shows the existing "Couldn't reach
  pricewatch" screen.

**Found on the way.** Chromium's installability check
(`Page.getInstallabilityErrors`) answers `[]` for anything in Playwright's
default headless shell, even a page without a manifest: a test there proves
nothing. Full Chromium (`channel: 'chromium'`) judges it, but reports
`in-incognito` for a normal test context, so the test uses a persistent
profile and starts with a negative control (no manifest → `no-manifest`).

**Live check.** `https://<host>.<tailnet>.ts.net/manifest.webmanifest` is
200 `application/manifest+json`; full Chromium on the server (phone
viewport) against the Tailscale address: no installability or manifest
errors. Not yet tried on a real Android phone (that's the user's how-to-test).

**Tests.** Web e2e: manifest fields, every icon served and PNG sizes read
from the files, apple-touch-icon, link and theme-color tags on both pages,
manifest parse errors none, Chromium's installability verdict (with the
negative control). 239 shared, 142 server, 8 extension, 8 web.

Round 3 complete.

## Phase 15: extension updates and popup health (done 2026-12-05)

**Built.**
- Build id: every extension build gets one (`PRICEWATCH_BUILD`, or time +
  random), baked in as `__BUILD_ID__` (`lib/build.ts`) and written to
  `dist/build.json` with the version and build time.
- Background service worker (`src/background/background.ts`, fixed name
  `background.js`, `alarms` permission): every 15 minutes, and at browser
  start, re-reads its own `build.json` from disk (unpacked extensions' files
  are read from disk) and calls `chrome.runtime.reload()` when it isn't the
  running build. Also answers `{type:'check-build'}` (Options → Updates →
  Check for an update now).
- Server: the image builds the extension and packs it
  (`tools/pack-extension.mjs`: tarball, build.json + sha256 + size, the
  scripts) into `extension/pack`; served open at `/extension/build.json`,
  `/extension/pricewatch-extension.tar.gz`,
  `/extension/pricewatch-extension-update` and `/extension/install.sh` (the
  server's address filled in: PUBLIC_URL, else the address it was fetched
  from).
- Laptop: `extension/updater/install.sh` (no root) installs
  `~/.local/bin/pricewatch-extension-update` and a systemd user timer
  (1 min after login, every 15 min), then runs it once. The updater downloads
  a new build, checks sha256 and the build id, unpacks beside the folder and
  swaps it in with two renames; nothing left behind.
- Popup: red "pricewatch is unwell" (watchdog details), yellow "the last
  backup failed" (with a dashboard button), yellow "this extension is out of
  date" when the server's build differs and is over an hour old, with the
  install command and a Copy button. Options: this build, the server's build,
  the install command, Check for an update now. Manifest 0.2.0.

**Found on the way.**
- `chrome.runtime.reload()` turned the extension **off** in test Chromium
  ("can't verify where this extension comes from"), headless or headed,
  loaded by command line or by CDP `Extensions.loadUnpacked`. The cause:
  Developer mode off in the test profile. With
  `extensions.ui.developer_mode: true` in the profile's Preferences (as in
  Brave, where Load unpacked needs it), reload works. The e2e test uses such
  a profile; the README says to keep Developer mode on.
- A test of a reload must ask the background worker what it is running: a
  newly opened extension page loads the new files from disk anyway.
- The installer's served-address placeholder also rewrote the `sed` line
  meant to fill in the updater, leaving the updater pointing at a literal
  placeholder: the installer now has its own (`@PRICEWATCH_URL@`).
- `spawnSync` of a script that curls the test server in the same process
  deadlocks (the event loop is blocked): the test spawns asynchronously.

**Live (2026-12-05).** Deployed; `/extension/build.json` serves build
`…-0ee5a1`, the installer has the Tailscale address filled in, and the
served updater, run on the server against the Tailscale address into a
temporary folder, installed it and then reported up to date. Not yet run on
the laptop.

**Tests.** `extension-updater.test.ts` (real pack tool, real server, the
real scripts under sh with systemctl stubbed: install, up to date, swap,
sha256 refused, unreachable, installer and its timer, PUBLIC_URL), extension
e2e (popup notices shown and hidden; the worker reloads into a new build put
on disk). 239 shared, 149 server, 10 extension, 8 web.

## Phase 16: prices from your browsing, browse-only stores (done 2026-12-05)

**Built.**
- Migration 5: `items.browse_only`, `items.last_seen_at`, history source
  `browse`, the due index excludes browse-only listings.
- `recordObservation` (record.ts): a reading from the extension. Price,
  stock and history like a check, but no `checks` row (the watchdog judges
  the server by those) and the schedule, retries and failure streak are left
  alone. The first reading of a never-checked listing is its baseline. One
  per listing per 10 minutes (server-side, `last_seen_at`).
- Changes are now measured from the last reading of either kind
  (`repo.lastReading`: server or browse, not the unconfirmed add-time row),
  so a drop seen while browsing is alerted once and the next server check at
  that price is quiet.
- Alerts from browsing say "Seen while you were on the page", and never
  repeat what the listing was alerted about in the last 7 days (a drop to
  that price or lower, back in stock, the same target). Without this, a
  member or local-store price in your browser against the server's anonymous
  one would alert on every visit (tested).
- API: `POST /api/items/:id/observe` (the page must be on the listing's
  host, same currency), `GET /api/items/watch` (tracked pages for the
  extension), `browseOnly` on add (default on for the blocking stores) and
  patch (on: failure state cleared; off: checked straight away), check-now
  refused for browse-only, add-by-URL on a blocking store explains instead of
  loading it. Watchdog: browse-only listings don't count as stale or toward
  recovery. Stats, sparklines and charts count browse readings.
- Shared: `normaliseUrl` moved to shared (the extension matches tracked pages
  with the server's rule), the list of blocking stores with their names.
- Extension 0.3.0, no new permissions: the background worker listens for
  finished page loads; Brave only shows it the address of pages on stores
  you allowed (`optional_host_permissions`, asked per store as
  `https://*.<domain>/*`). A tracked page is read with the extractor (one
  retry after 2.5 s for late prices) and sent. Opening the popup on a
  tracked page also reads it (the toolbar click allows that tab).
  Options: on/off switch, the tracked stores with Allowed / Not allowed /
  Stop, "Let pricewatch read prices on the stores you track", the last 10
  readings. Popup and dashboard: "Updates on visits" badge, "Updated when you
  visit · last seen …", the browse-only switch, no Check now for them,
  "Allow reading <store> pages".

**Found on the way.**
- The test build has every site allowed, so the per-store gate was otherwise
  untested: a test copies the build with only the server allowed and shows
  the page isn't read (while the worker does reach the server and knows the
  page is tracked).
- A test that clears the extension's storage turned the watcher back on (it
  defaults on), and later tests' pages got read: tests keep it off until the
  browsing tests.
- Recognising a tracked page needed one rule everywhere. The popup ignored
  the query, while the worker wanted the normalised URL exactly, so a visit
  from a search result (eBay's `?_trkparms=…`, a missing trailing slash)
  showed "Tracked" and was never read. Now `sameListing` in shared/src/urls.ts
  is used by both: tracking parameters never count, a listing stored without
  a query matches the page with other parameters and either trailing slash,
  one stored with `?variant=` must match exactly, and Amazon matches by ASIN.
- A reading whose page shows a different barcode or model number than the
  listing is refused (`different_product`): a wrong page must not send a
  false "big drop".
- Popup item details overflowed with a long "Same product as…" list (grid
  column sized by the select): `minmax(0, 1fr)`.

**Live (2026-12-05).** DB backed up (`backups/pricewatch-20261205-013127.db`),
deployed, migration 5 applied, `/api/items/watch` lists the 20 listings,
extension 0.3.0 published for the updater. Not yet used from the laptop, and
the generic reader hasn't been tried on a real blocking store's page.

**Tests.** `browse.test.ts` (16: dedupe both ways, no checks row, the
10-minute rule, baseline, the member-price flip for drops, stock and target,
stats, browse-only add/alerts/check-now/switching, observe validation, watch
list, add-by-URL, watchdog, different product), `shared/test/urls.test.ts`
(the matching rule), extension e2e (a tracked page opened from a search-style
link is read and
alerted, not again within 10 minutes, untracked pages ignored, Options
listing; tracking a Kogan page is browse-only; no store permission: nothing
read). 245 shared, 165 server, 13 extension, 8 web.

## Phase 17: price-match hints (done 2026-12-05)

**Research (2026-12-05).** Each store's own policy page was loaded in the
server's browser (honest profile, like the checks) and read in full; third-party
guides were used only to find the pages.
- Offer hints: Officeworks (beats 5%, page "last updated Sep 2026"), Bunnings
  (beats 10%), Anaconda (beats 10%, in store only), Supercheap Auto (says it
  beats, no amount on the page: hints say "under $X", never a made-up %), BCF
  and Rebel (match, ABN, no marketplace), Myer ("may" match, in person, needs
  a competitor with Australian stores), Appliances Online (match, 14 days,
  agency brands listed on the page), Umart (match, names Amazon and eBay as
  excluded).
- No policy on their own pages: Scorptec (help centre: "no official price
  matching policy"), The Good Guys (only the 30-day guarantee: store credit,
  Gold Service Extras), Big W (the Woolworths newsroom called its Black
  Friday 2026 promise its first ever), PLE, Centre Com, Mwave, Target, Costco
  (FAQ and terms pages), Amazon AU, Kmart (/pricematch now opens the home page).
- Couldn't read: JB Hi-Fi (no policy page anywhere on its site: help pages
  and the Shopify sitemap searched; widely reported to match, so it may be
  worth a re-read if JB publishes one), Harvey Norman and Bing Lee (block the
  server and WebFetch; their policy pages exist). Kogan, Dick Smith, eBay,
  Catch not checked.
- Raw page texts and the probe script: ~/.cache/pricewatch-research
  (probe.mjs, out/*.txt). Not in the repo (they carry an IP-guessed suburb).

**Built.**
- server/src/pricematch.ts: POLICIES (kind, %, source, date read, summary, how
  to claim, conditions, competitor rules, excluded brands), TRAITS per store
  (physical stores, marketplace all/some, members only), `identity()` and
  `hintsFor()`. A hint needs the cheaper listing in stock (exactly), read in
  the last 3 days (visits count), the matcher's listing priced and not out of
  stock, the same model, and the policy's rules. Caveats say what pricewatch
  couldn't check (same model, "if Amazon AU sells it itself", Bunnings
  Marketplace, a browse-only price's age, a policy read over 6 months ago).
- `identity()`: barcodes decide; else a model number (MPN or a letters+digits
  title token, store suffixes allowed) confirms; two model numbers that
  differ, or titles naming two models of one family (shared start of 4+
  characters, then different: WH1000XM5/WH1000XM6), are a conflict: no hint.
- GET /api/groups: `priceMatch` (best first). GET /api/price-match: the table.
- Alerts: drop, big drop and target alerts get one more line (as the cheaper
  listing first, else as the matcher). Message only: dedupe keys and which
  alerts are sent don't change. Freshness is judged at the reading's time.
- Bunnings Marketplace: ProductData.marketplace, set by the Bunnings reader
  from the "Marketplace | Online only" fulfilment card (own items have no
  card: not known, so their hint keeps the caveat). Migration 6
  `items.marketplace` (1/0/NULL). A marketplace listing never beats, and isn't
  a competitor where the policy leaves marketplace sellers out.
- Popup: best hint under the product name; the store's details show the hint,
  how to claim, conditions, caveats, the policy page and the date read, and a
  link to the dashboard's list. Dashboard: the same, plus `#/price-match`
  (footer link). Extension 0.4.0.

**Found on the way.**
- The live "Sony WH-1000XM6" product holds two Myer listings (18, 19) that
  are WH-1000XM5 pages (no barcode or model number on Myer's pages, so
  nothing vetoed them). Hints skip them; the user should Separate them.
- The Bunnings Sony listing is a Marketplace item (online only): it would have
  produced the only live hint ("Bunnings beats Officeworks by 10%"), which
  Bunnings' policy excludes. Hence the marketplace flag.
- formatCents writes whole dollars without cents ("$399").
- The new fixture (bunnings-marketplace.html) was scanned for IP-guessed
  location (VIC, postcodes, "your/my/nearest/selected store", location JSON
  keys): none. Bunnings product pages carry no store or suburb without a
  chosen store.

**Live (2026-12-05).** DB backed up (backups/pricewatch-20261205-214405.db),
migration 6 applied, listing 21 re-checked (marketplace = 1). No hint fires on
the live data right now, correctly: Officeworks ($418) is the only XM6
listing at a store with a policy, and no in-stock XM6 listing is cheaper
(the $389.95 Myer listings are XM5s; Bunnings is a Marketplace item).

**Tests.** server/test/pricematch.test.ts (policy table shape, every known
store has a policy and traits, identity, every hint rule, marketplace, alerts
carry the line without changing what's sent), api test for the endpoints,
Bunnings marketplace fixture, popup and dashboard e2e (hint texts, claim,
policy link, policies page; screenshots in .shots). 247 shared, 191 server,
14 extension, 9 web.

## Phase 18: automatic re-search (done 2026-12-05)

**Built.**
- server/src/autofind.ts: `dueProducts()` (opted in, a listing not paused,
  nothing queued or running, last find of any kind, else when the product
  was added, at least FIND_EVERY_DAYS ago; longest waiting first) and
  `AutoFinder.tick()` (every minute from the maintenance interval; inside
  01:00-05:00 in TIMEZONE, once a night: settings key `autofind.night` = the
  local date, set only when a find was started; skips products with no store
  left to search).
- Finder: `start(..., { auto: true })` queues like any find (same per-store
  slots and gaps) but leaves the remembered ticks (`find.off`) alone;
  `defaultStoresFor()`; finds and `lastFind` carry `auto`. Its end alert:
  only listings no earlier find of the product turned up, and not tracked,
  count as news; none → no alert (logged), the results page stays. Title
  "Found at N more stores: <name>", message ends "From the automatic search
  every 30 days."
- Migration 7: `groups.auto_find` (default 1), `find_runs.auto`.
- Config: FIND_EVERY_DAYS (30, 0 = off), TIMEZONE (Australia/Sydney);
  BACKUP_TIMEZONE now optional and defaults to TIMEZONE (.env.example
  updated). /api/status config has findEveryDays.
- API: groups have `autoFind` and `autoFindAt` (due from; null when off);
  PATCH /api/groups/:id takes `autoFind` (and name is now optional).
- Dashboard Edit product and popup product details: "Search other stores
  again automatically (every 30 days, at night)" with "Next: the first night
  after 2 Jan" (or the server-off note). Automatic finds' results page says
  what it is. Extension 0.5.0.

**Live (2026-12-05).** DB backed up (backups/pricewatch-20261205-220236.db),
migration 7 applied, startup log says autoFind every 30 days 01:00-05:00
Australia/Sydney. Nothing is due yet: every product was added or searched
2-4 Dec, so the first (Fellowes stapler) is due from 1 Jan 2027, then one
product a night.

**Tests.** finder.test.ts "automatic re-search" (night window edges, one a
night, longest waiting first, last time's ticks used and kept, opted out /
all paused / nowhere left / FIND_EVERY_DAYS=0 skipped, quiet run sends
nothing but keeps results, news alerts with the tap link), api test
(autoFind, autoFindAt, PATCH), config test (time zones), popup and
dashboard e2e (switch saves, automatic find note). 247 shared, 196 server,
15 extension, 10 web.

## Phase 19: weekly summary (done 2026-12-06 Sydney time)

**Built.**
- server/src/summary.ts: `buildSummary(repo, cfg, {health, backup}, now, days)`:
  - drops: listings read this week, buyable now, cheaper than at the week's
    start (or their first reading this week), biggest % first, with the
    stats note when it's a "Lowest…" one;
  - lows: not dropped this week but "Lowest in 90 days / in over a year /
    since tracking began" (the last only once tracked 14+ days; "Lowest in
    30 days" isn't news);
  - back in stock: an out→in change this week and in stock now;
  - not checking: server-checked listings whose last check failed;
  - finds: finished this week with listings not tracked yet;
  - health: watchdog unwell and a failed backup make it never empty; else
    "All well: N checks this week (K failed), last backup …".
  Paused listings and prices not read this week are left out. `empty` = nothing to say.
- `summaryText()`: title counts what's in it ("Your week: 1 price drop, 1 new
  find"), sections of at most 5 lines ("…and N more"), health line last.
- `WeeklySummary.tick()` every minute: SUMMARY_DAY at/after SUMMARY_TIME in
  TIMEZONE, once that day (settings `summary.sent`, set even when skipped);
  empty → logged, no alert. Alert kind `summary`, default priority, dedupe
  `summary:<date>`, tap → PUBLIC_URL/#/summary. `nextAt()`/`schedule()`.
- Config: SUMMARY (on), SUMMARY_DAY (sun; "Monday" etc. accepted),
  SUMMARY_TIME (18:00). GET /api/summary?days=7|..31 → summary + schedule.
- Dashboard: Week tab (#/summary, ?days=7/14/30): schedule line (in the
  server's time zone), health warning, sections with links to the listing
  (opens it on Products) and to finds. Alerts tab: 🗓️ links to it.

**Live.** Deployed; the first summary is due Sun 6 Dec 18:00 Sydney. A preview
(GET /api/summary) had one drop (grill press, Amazon, −35.9%), one find (the
Samsung monitor) and "All well: 170 checks this week".

**Tests.** server/test/summary.test.ts (each section's rules, stale/paused
left out, tracked finds aren't news, the two-week rule, empty vs health
problems, the alert text, 5-line cap, the schedule: day/time/after-hours/once,
quiet week not sent, SUMMARY_DAY/TIME/off), dashboard e2e (Week tab, row text,
link opens the listing, schedule line). 247 shared, 205 server, 15 extension,
11 web.

## Phase 20: sale-season predictions (done 2026-12-06 Sydney time)

**Built.**
- server/src/seasons.ts:
  - EVENTS calendar (checked 2026-12-06): EOFY 1–30 Jun; Prime Day as
    announced by Amazon AU (2024 16–21 Jul, 2025 8–14 Jul, 2026 7–13 Jul),
    other years 7–20 Jul marked estimated; Black Friday week (Monday before
    the 4th Friday of November to Cyber Monday); Boxing Day 26 Dec–3 Jan.
    Click Frenzy left out: its operator went into liquidation in March 2026
    (Wikipedia), and its past dates couldn't be confirmed.
  - `dips()`: buyable stretches at least 5% under the time-weighted typical
    price of the 90 days before (needs 14 days of history first);
    back-to-back stretches merge.
  - `seasonFor()`: repeat = dips in the same or a neighbouring half-month in
    2+ different years (most years wins); last_year = 365+ days tracked, no
    repeat, deepest dip of the last year at least 10%. On sale more than 25%
    of the time: nothing. An event names it when at least half its dips fall
    in that event's window (±3 days). `next`: the event's next window, else
    a fortnight from 3 days before the day the latest sale started
    (estimated).
- Stats (/api/items?stats=1, history series) carry `season`; the popup and
  dashboard listing details and the history page's Price patterns show it.
- Weekly summary: "Sales coming up" when a listing's next window starts
  within 21 days or is on now; counts toward "something to say".
- Extension 0.6.0.

**Found on the way.** Taking the next window from the start of the
half-month made a mid-December season say "on now" on 6 December: unnamed
seasons now take the day the last sale actually started.

**Live.** Deployed. No listing has a season yet (the oldest history is from 2
Dec 2026), as expected; the first possible ones are a year away.

**Tests.** server/test/seasons.test.ts (calendar dates, half-months, dips
rules, Black Friday two years with next year's dates, too little history,
one-year EOFY low and a 7% non-claim, Boxing Day across the new year, Prime
Day across neighbouring half-months, an unnamed season, always-on-sale, three
Novembers beat two Junes), summary test (Sales coming up at 15 days, not at
29), dashboard e2e (season line, Sales coming up). 247 shared, 217 server,
15 extension, 12 web.

Round 4 complete.

## Phase 21: wrong-product warnings (done 2026-12-06 Sydney time)

**Built.**
- server/src/identity.ts, on top of pricematch `identity()`:
  - `conflictParts()`: two listings are different items when their barcodes
    differ or they name two models of one family (model tokens sharing at
    least 4 leading characters: WH1000XM5 vs WH1000XM6), given back as
    written ("WH-1000XM5"). Unrelated model numbers alone aren't a warning:
    stores mix maker models and part numbers (live Google TV Streamer: GRS6B
    at Amazon, GA05662-AU at Officeworks).
  - `productConflicts()`: a listing is flagged when it conflicts with more of
    its product's listings than it agrees with; two listings that only
    disagree with each other are both flagged. Reason: "WH-1000XM5 here,
    WH-1000XM6 on the others" (or "on Myer" when there's one).
  - "It's the same product" stores `identitySig()` (barcode|model number) in
    `items.identity_ok` (migration 8), so it's asked again if either changes.
  - `wouldConflict()`: the same check for a listing that isn't added yet.
- API: every listing carries `identity {flagged, reason, with, ok}`, a product
  carries `flagged` (count). Flagged listings don't count for `cheapestItemId`
  or price-match hints. `PATCH /api/items/:id {identityOk}`. Suggestions and
  find results carry `conflict` (the reason it would be flagged). Group
  history series carry `flagged`; Compare leaves those lines out. Finds build
  their search (terms, model numbers, reference price) and alerts their hints
  from unflagged listings only.
- Popup and dashboard: "⚠ 1 store may be a different item" on the product,
  **Different item?** badge, a note in the listing's details with
  **Separate** / **It's the same product**. The add form and the popup's
  "Same product as…" no longer preselect a barcode/model match that would be
  flagged, and say why; find results say it on the row. Compare counts lines
  without them and says how many were left out.
- Weekly summary: "Check these: maybe a different item" (counts as something
  to say), on the Week tab too.
- Extension 0.7.0.

**Found on the way.** The phase 20 dashboard test assumed no sale event near
today's date; in December a sale ten days out touches the Boxing Day window
and takes its name, as designed. The test now allows an event name.

**Live.** Deployed (DB backed up first: backups/pricewatch-20261206-004606.db).
The Sony WH-1000XM6 product (group 12) has exactly its two Myer WH-1000XM5
listings (18, 19) flagged, and the week summary lists them under Check these.
Nothing else is flagged (the Google TV Streamer isn't).

**Tests.** server/test/identity.test.ts (the live XM6 product, the live TV
Streamer, two-way barcode conflict, same-product until the model changes,
nothing to compare, before adding), api test (flag, cheapest, same product
and undo, suggestions), summary test (Check these), dashboard e2e (badge,
note, Compare, Week, same product), popup e2e (Separate), find profile
  without the flagged listings. 247 shared, 227
server, 16 extension, 13 web.

## Phase 22: Amazon seller and stock (done 2026-12-06 Sydney time)

**Research (live, 2026-12-06, honest profile).** Amazon AU's buy box names
the seller in `#merchantInfoFeature_feature_div` ("Sold by" under "Ships
from" in `#fulfillerInfoFeature_feature_div`, or one "Shipper / Seller" row);
Amazon itself is "Amazon AU". Cases captured as fixtures: sold by Amazon AU
(Kindle Paperwhite), ships from Amazon + sold by THIL TRADING AU with "Only 4
left in stock" (LEGO 30380), shipped and sold by Prismtek (Sony XM6
B0F7S442X8), "Temporarily out of stock" but orderable (Monopoly), "Currently
unavailable" (Echo Dot 4th gen), and no featured offer ("Price higher than
typical… See All Buying Options": the live Google TV Streamer).
Myer Marketplace items carry a description line "This item is sent directly
from our Marketplace partner: My Plaza"; Myer's own items say nothing. Four
Target pages (massage guns, trampolines) showed no seller label at all.

**Found on the way.** Live listings 12 (Google TV Streamer) and 20 (Sony XM6
B0FRDMGJRH) never had a real price: with no featured offer the Amazon reader
found none, and the generic heuristic reader took a sponsored carousel item's
price ($200 RRP of a "10-Inch Portable TV"; $499.95 likewise). Every reading
of both, and the TV Streamer "Price drop" alert of 5 Dec, came from that.

**Built.**
- shared: ProductData `seller`, `shipsFrom`, `availability`; Partial_
  `settled` (fields a site extractor read as absent: later strategies don't
  fill them). Amazon settles price, was price, stock and the buy box; reads
  the visible availability line (no inline-script JSON), seller/shipper from
  the first non-used buy-box row, marketplace = seller isn't Amazon AU. No
  featured offer: no price, out of stock, "No featured offer: see all buying
  options". Myer: marketplace partner from the attribute list. Scrub: Myer's
  delivery/store postcode spots.
- server: migration 9 (items.seller, ships_from, availability). A reading
  that reports a buy box (seller or availability) replaces all of it,
  including gaps; others only add a marketplace flag (buyBoxArgs, for checks
  and browse readings; observe accepts the fields). Back-in-stock after "No
  featured offer" is "Buyable again: … has a featured offer again · $X · sold
  by Y". Hint caveat names a known marketplace seller.
- Popup and dashboard: the stock badge uses the page's own words where short
  ("Only 4 left in stock", "No featured offer"); "Sold by … · ships from …"
  line. Extension 0.8.0 (browse readings send the buy box too).

**Live.** Deployed (DB backed up: backups/pricewatch-20261206-011452.db).
After a check: 5 LISEN Space / ships from Amazon, 6 DFWEIHUI LLC / ships from
Amazon, 17 Prismtek, 12 and 20 No featured offer (out of stock), Myer 18/19
not known. 12 and 20 still carry their fake last prices and history: left
for the user to decide.

**Tests.** Amazon buy-box fixture tests (6 new pages + the 3 old), the
no-offer trap (the heuristic alone finds the carousel price in the fixture),
Myer partner, record (replace vs keep), alert (Buyable again), hint caveat,
dashboard e2e (seller line, badges). 272 shared, 230 server, 16 extension,
14 web.

**Cleanup (2026-12-06, at the user's go-ahead).** Listings 12 and 20 reset:
their 8 history rows (all carousel prices) deleted; price, was price,
drop-alert reference and baseline cleared; target re-armed. Backup first:
backups/pricewatch-20261206-012137.db. A check right after recorded each as
out of stock with no price (no featured offer), as the new baseline.

## Phase 23: price drop after you buy (done 2026-12-06 Sydney time)

**Research (each store's own pages, read 2026-12-06 from the server).**
Research texts and probes in ~/.cache/pricewatch-research/returns.

| Store | Change of mind | After-purchase price |
|---|---|---|
| Amazon AU | 30 days from delivery, unopened, items fulfilled by Amazon AU (incl. sellers' items shipped from Amazon); Apple-branded new: 14 days; $7 return shipping unless "Free Returns" ($50 large); bought 1 Nov–31 Dec 2026: until 31 Jan 2027; seller-shipped: the seller's policy | none |
| JB Hi-Fi | 30 days, unused and unopened (CDs/DVDs/games 90) | none |
| The Good Guys | 30 days, unused and unopened (2020 brochure, still linked) | 30-Day Price Guarantee: with Gold Service Extras, 120% of a drop there or at an approved competitor as store credit, claim online within 30 days |
| Officeworks | 30 days, in store, unused, original packaging, receipt, ID over $50 (page updated 21 May 2026) | none (price beat says nothing about past purchases) |
| Bunnings | no time limit stated; unused, original packaging, receipt; Marketplace items go back to the seller | none |
| Anaconda | 28 days | before buying only |
| Supercheap, BCF | 30 days; bought 1 Nov–26 Dec 2026: 60 | none |
| Rebel | 30 days; bought 1 Nov–31 Dec 2026: 60 | none |
| Myer | 30 days; bought Nov–Dec (every year): end of January; not clearance | before buying only |
| Appliances Online | 30 days from delivery, unopened (opened: credit less 20%) | none |
| Umart | 30 days, factory sealed, price paid refunded | none |
| Scorptec | 30 days, unopened, under $1,000; refunds the lesser of price paid and current price | none |
| Target | 60 days (OnePass 365) | none |
| Costco | any time; 90 days for TVs, computers, major appliances | none |
| Centre Com, Mwave | no change-of-mind returns | none |
| PLE | not stated | none |

The Good Guys' approved-competitor list is a script-filled dropdown on its
claim form: not read.

**Built.**
- server/src/aftersales.ts: AFTER_POLICIES (dated, linked), `windowFor()`
  (days / no_limit / none / not_found / seller; dated extensions, Myer's every
  year; Apple at Amazon; marketplace items to the seller), fixed at purchase
  time and stored as JSON on the purchase. Watch lengths: no limit 90 days,
  not found / seller 30 days. `purchaseDropLines()`.
- Migration 10: purchases (price_cents, bought_on in TIMEZONE, window JSON,
  alerted_cents). POST /api/items/:id/purchases (defaults: current price,
  today; no future day, at most a year back), DELETE /api/purchases/:id;
  listings carry `purchase` (short, line, guarantee, returnsOpen, watching).
  /api/price-match carries `afterPurchase`.
- Alert `bought_drop`: latest purchase, in stock, under the price paid and
  under the last one alerted, while watched; takes over that check's drop,
  target and back-in-stock news (one notification). High only when a
  return or the guarantee could recover it. The Good Guys line names the
  cheapest unflagged, in-stock, fresh listing elsewhere. Amazon: says when
  the seller changed since you bought. No alert for no-returns stores.
- Weekly summary: "Since you bought" (under the price paid while watched,
  or the window ending within 7 days).
- Popup and dashboard: I bought this (price, day), "Bought for … · returns
  until …" line, the purchase box (policy line, guarantee, store's page,
  Remove purchase, Pause checks once no longer watched). Week tab section,
  policies page "After you buy" table, 💰 in Alerts. The policies page no
  longer says pricewatch can't see the marketplace seller (phase 22).
  Extension 0.9.0.

**Live.** Deployed (backup backups/pricewatch-20261206-014750.db). No
purchases created on the live server: the user adds a real one.

**Tests.** aftersales.test.ts with fixed dates (3 Dec + 30 = 2 Jan, BCF and
Supercheap 26 vs 27 Dec, Rebel 31 Dec, Amazon 2026 vs 2027, Myer November
2027, Apple 14 days, seller-shipped vs ships from Amazon, no limit / none /
not found / Bunnings Marketplace, Scorptec, the Good Guys guarantee line,
seller changed), alert tests (takeover, new low only, out of stock,
Back in stock riding along, Centre Com, Scorptec default, after the
watch), API, summary, dashboard e2e (buy, drop, Week, policies table,
remove), popup e2e, a browse reading right after an ordinary drop alert. 272 shared, 248 server, 17 extension, 15 web.

## Phase 25: 14 more stores (done 2026-12-06 Sydney time)

The user picked all 14 stores the phase 24 probe could read; the six that
block the server (Coles, Dan Murphy's, Mitre 10, Total Tools, Temple &
Webster, EB Games) are not added at all. Four batches, each committed with
its tests and policies. Two or three product pages per store were read
first (`./dev.sh extract`), structured-data stock was compared with the
visible buy button on 6–16 pages per store, and searches were tried with a
product name or model number, not just a category word.

| Store | Reader | Search | Notes |
|---|---|---|---|
| Chemist Warehouse | JSON-LD; "Don't Pay RRP" as was | `/search?query=` (the old `searchtext=` shows "undefined") | Marketplace partners' "Online Only" items |
| Priceline | JSON-LD; Was/Now sticker | `/search/<q>` | Pulse Rewards offers ignored |
| Petbarn | ProductGroup variant per size; listing pinned to `/p/<slug>/<sku>` (canonical link drops the size) | `/catalogsearch/result/q/<q>`, barcode ✓ | Non-member price |
| Kathmandu | ProductGroup across colours and sizes: `?variant=` reads a size, else the page's colour (in stock if any size buyable online) | Searchspring reads `?query=` (`?q=` gives an empty grid), barcode ✓ | Regular, not Member, price; cart drawer's "$20 with a $50 spend" offers |
| Macpac | microdata | `/search/go?q=` | Cards: standard price when the sale price is a club price |
| Repco | JSON-LD; model number from the title | `/search?text=` (model numbers work) | **Stock unknown**: JSON-LD always InStock, cards always outOfStock, no buy button without a chosen store. Member prices ignored (JSON-LD has the regular one) |
| Autobarn | JSON-LD; struck price as was | `/ab/search?text=` (part numbers work) | |
| Sydney Tools | JSON-LD | `/search?p=1&q=` | |
| Spotlight | Anaconda's platform: Full Price, Add to Cart stock | `/en-au/search?q=`, barcode ✓ | VIP ignored; listing keeps the colour |
| IKEA | JSON-LD; article number as model | `/au/en/search/?q=` | Only `/au/en/`; store and postcode from the IP scrubbed |
| David Jones | JSON-LD; was from the screen-reader price sentence; model from the name | `/search?q=` | Hashed class names avoided |
| MSY | JSON-LD; "Was:" | `/search.php?keywords=` (model numbers work) | |
| Camera House | JSON-LD, only on pages with Product JSON-LD (categories share the URL shape); "before-cashback" struck price as was | Searchspring cards | Brand cashback never lowers the price |
| Ted's Cameras | JSON-LD; its "mpn" (own item number) dropped | Nosto grid only, barcode ✓ | |

Shared changes: `noGuess` (site readers stop the heuristic guessing price,
was price or stock: an out-of-stock page can't take a carousel's price);
a site reader's canonical URL wins over `<link rel=canonical>`; Repco and
Autobarn URLs normalise to `/p/<code>`; scrubber rules for IKEA; the
trimmer keeps `data-cy`, `data-identifier-id` and `data-dm-surface`.

Finds: sections gained Cameras (ticked by default) and opt-in Health and
beauty, Pets, Auto parts (also for Supercheap Auto), Tools (also for
Bunnings), Craft and sewing, Furniture: ticked only for a product already
listed in one of their stores. 23 stores are ticked by default (was 17: Mwave isn't searchable); with
the live timing (20 s a load, 75 s gaps, one at a time) that is about half
an hour for a product at one store, about 45 minutes for all 31. A find
remembers as "left unticked" only stores that were offered ticked, so the
opt-in ones aren't switched off for good by the first ordinary find. A
product at Bunnings also searches Sydney Tools (the live Sony XM6 does).

Policies (read 2026-12-06, `CHECKED_R5`): match or beat: Spotlight (10%,
in store, physical competitors), Petbarn (.com.au competitors only: new
`auDomain` rule), Macpac, Autobarn (no member prices), Sydney Tools (no
Festool or Fein), David Jones, MSY (Umart's page, same group); may match:
Camera House, Ted's; none: Chemist Warehouse, Priceline, Kathmandu, Repco,
IKEA. Returns: Chemist Warehouse 7 days from delivery, Priceline 30 (365
OnePass), Petbarn 30, Kathmandu 60, Macpac 60, Repco 30, Autobarn 14 from
delivery, Spotlight 28, IKEA 365, David Jones 19 (online, refunds for a
limited time), MSY 30 sealed; none at Sydney Tools; exchange only at Camera
House and Ted's. Extension 0.10.0 (reader bundle).

**Tests.** 400 shared, 251 server, 17 extension, 15 web.

**Live.** Deployed (backup backups/pricewatch-20261206-034009.db); one
search per new store from the server's host, all returning results (Chemist
Warehouse's card titles fixed after it: a badge's alt text won). No listings
added.

## Phase 26: research, location, JB policy and titles (done 2026-12-06 Sydney time)

**Location setting.** Dashboard → Settings (footer link): postcode and
suburb, kept in the `settings` table under `location`, with the state worked
out from Australia Post's postcode ranges (`server/src/location.ts`).
`GET`/`PUT /api/settings/location` (body only; `null` clears it). Validation
errors never echo the value; Fastify logs only method and URL. Not used by
anything yet: phases 27 and 28 will.

**Research.** One product page per store (32), then the store picker by hand
for chains showing store stock, always with postcode 2000. Verified store
choice: Repco (cookie `repco-au-myStore`), Officeworks (`OW_STORE_*`), IKEA
(`nav_state`), Supercheap (`preferredStore_supercheap-au` on the www host,
geo flags preset; BCF and Rebel share the platform). Bunnings refuses its
stock request from the server (403). Pickers not verified: Chemist
Warehouse, Priceline, Autobarn, Camera House, Macpac, Good Guys, PLE,
Scorptec, Umart, MSY. Centre Com and Ted's list every store's stock on the
page. Many stores already choose a store from the server's IP. The report
table is in PLAN.md (Phase 26 findings); raw captures stay in
`~/.cache/pricewatch-research/r6`.

**JB Hi-Fi policy.** No written policy on its site (sitemap's 660 pages,
help pages, terms of sale); every product page says "Seen it cheaper? Ask
for a JB Deal!" (live chat, 13 52 44). Now `may_match`, no rules or
conditions; price-match tests use Scorptec as the no-policy competitor.

**Titles.** Microdata reads only a Product scope's own properties (an
`itemprop` whose nearest item scope is the product), so a breadcrumb's
"Home" inside the Product scope no longer names it (fixture
`generic/tommy-tshirt`). Migration 11: `items.title_edited`. A title is
yours when you typed or changed it when adding (the add forms send the
page's `readTitle`; the same text means it's the page's) or renamed it
since; finds add titles as the page's. Checks update the page's titles and
never yours. Existing listings count as yours (nobody recorded whether the
add form's title was changed). The Amazon "/Audio and HiFi/" is Amazon's own
title, so the reader is unchanged. Extension 0.11.0.

**Tests.** 402 shared, 256 server, 17 extension, 16 web.

## Phase 27: home stores (done 2026-12-06 Sydney time)

**Which chains.** Cookie-only store choice verified before building (one
product page each, a Sydney store from a 2000 search): Repco
(`repco-au-myStore`), Officeworks (`OW_STORE_NAME` with the store's postcode in
`OW_STORE_POSTCODE`/`OW_DELIVER_POSTCODE`, `OW_LOCATION_SOURCE=USER_SET`),
Supercheap, BCF and Rebel (`preferredStore_<site>-au` on the www host plus the
`isGeoLocation*` flags, or the site replaces it from the IP). **IKEA dropped**:
it writes its own `nav_state` (the store nearest the server's IP) over any we
set, as a cookie or from a page script. BCF shows no store stock on products
with options until one is chosen.

**Store lists.** `tools/store-lists.mjs` writes
`server/src/data/home-stores.json` from each chain's own store finder, queried
by state name (Repco) or state capitals' coordinates (Super Retail Group's
`Stores-SearchPost`), and Officeworks' full list: Repco 310, Officeworks 177,
Supercheap 279, BCF 160, Rebel 153 (2026-12-06). States come from postcodes.

**Server.** `server/src/homestores.ts`: chains, store lists, the choice
(`settings.home_stores`), the cookies, and a BrowserPool hook so every load
(checks and finds) carries them. `GET /api/home-stores` (your state's stores,
or all when no location is saved), `PUT /api/home-stores/:chain`
(`{ storeId | null }`; the chain's listings are checked again soon).
Migration 12: `items.store_stock` (JSON `{ id, stock, note? }`), written by
server checks only and only where you chose a store, since pages also show a
store the site guessed; a reading for a store you've since changed isn't
shown. Not in history; back-in-stock and every alert stay on online stock and
never name the store (test).

**Readers.** `storeStock` on ProductData: SRG from the "(Your store)" box's
`data-products` (available / lowStock / unavailable), Officeworks from the
store's "Find in-store" line with the collect line as the note, Repco from
`.stock-status` with the in-store collect line. Fixtures `*-store` captured
with `CAPTURE_COOKIES` (new in `tools/capture-fixture.mjs`, passed through by
`dev.sh`). No other reader takes stock from store text.

**UI.** Settings: Home stores, a select per chain (your state's stores, or all
by state), saved on change. Listings (dashboard and popup): "At Sydney City:
in stock · Low stock". Extension 0.12.0.

**Tests.** 414 shared, 261 server, 17 extension, 17 web.

## Phase 28: delivery costs (done 2026-12-06 Sydney time)

**Research.** Each store's delivery page read from the server (and its FAQ
answers opened where hidden): `server/src/delivery.ts`, 32 entries, read
2026-12-06, in our words with the page linked. Kinds: free (Appliances
Online), included (Costco: "Price includes delivery" on product pages), flat
(Ted's $9.95, Priceline $9.95), threshold with a fee (Officeworks $7.95 metro
under $65, Myer $9.95 under $99, David Jones $9.95 to $100, Target $8 under
$60 for now, Macpac $12 under $100, Camera House $9.95 under $99, Petbarn
$6.95 under $49 metro), threshold with the fee below it not published (Sydney
Tools $99, Supercheap $130, BCF, Anaconda and Spotlight $120, Rebel $150 from
its product pages), from (IKEA from $9.99), checkout (JB Hi-Fi, Chemist
Warehouse, Centre Com, Bunnings), unknown (Umart, MSY, PLE, Scorptec, Mwave,
Amazon, The Good Guys, Kathmandu, Autobarn, Repco). "Over" and "or more" are
kept apart. Member offers (OnePass, Pulse Rewards, ClubTED, IKEA Family,
Out There Rewards, David Jones card) are recorded, not applied (phase 29).
No store publishes a postcode-zone table, so the saved location isn't used;
metro-only rules say "(metro)". Free click & collect where the pages say so.

**Applied.** At API output time, per listing on its own (`item.delivery`:
fee, total, text); no migration, nothing in history. The Cheapest badge,
alerts, the weekly summary and history keep the item price. Dashboard and
popup listings show the line; the product card shows "With delivery: $X at
<store>" only when delivery changes the store or the total; the policies
page has a Delivery table.

**Hints.** Where a policy's recorded conditions say "Their price including
delivery" (Officeworks, Bunnings, Anaconda, Supercheap, BCF, Rebel,
Appliances Online, Macpac, Autobarn, Spotlight), the competitor's price is
with its delivery: no hint when that isn't cheaper, the text says "$49.95
with delivery", and an unknown fee gives a caveat ("… counts Scorptec's
delivery, which pricewatch doesn't know: add it"). Petbarn (without
delivery), Sydney Tools (only interstate) and the rest are unchanged.

**Not done.** Per-item fees on product pages (Repco's delivery tab, Amazon's
per-item delivery line, which depends on the address Amazon guesses from
the server's IP). Extension 0.13.0.

**Tests.** 414 shared, 265 server, 17 extension, 18 web.

## Phase 29: member prices (done 2026-12-06 Sydney time)

**Asked.** The user is in every member-price program offered (Kathmandu,
Macpac, Anaconda, Rebel, Spotlight VIP, Petbarn, Priceline Pulse, Repco
Rewards, Club BCF, Supercheap) and no delivery-only one (OnePass, ClubTED,
IKEA Family, David Jones card). Kept in `settings.memberships`, set on the
dashboard (Settings → Member programs); the Repco/BCF/Supercheap answer
ticked all three.

**Readers.** `memberPriceCents` on ProductData, from member/regular pairs a
site extractor finds (`memberOffers`): extract() keeps the first whose regular
price is the price finally read and whose member price is lower, so another
size's or a carousel's pair never counts. Kathmandu ("Regular:"/"Member:" in
x-price), Macpac (club-price), Anaconda (CLUB) and Spotlight (VIP)
`.price-vip`, Petbarn (memberPrice/nonMemberPrice), Rebel/BCF/Supercheap
(JSON-LD priceSpecification with validForMemberTier, else "Member Price").
Fixtures: existing ones plus `bcf-member` (Club BCF $299.99 on $399.99,
live). Supercheap: same platform, no member price seen on three products.
Priceline and Repco show none on product pages.

**Your price.** Migration 13: `public_price_cents`, `member_price_cents` on
items and price_history (backfilled), `items.member_applied`. `price_cents`
is your price (members.ts `effectivePrice`), so drops, targets, cheapest,
stats, seasons and the summary need no change; alerts and the summary say
"(member price)". Joining or leaving recomputes the store's listings and
history from the two kept prices in one transaction and moves the alert
reference with them: no alert. A target your member price meets alerts at
the next check. Browser visits: the extension (0.14.0) always sends
`memberPriceCents` (null for none); older ones don't, and where your
membership applies their reading leaves the price alone (stock only). The
add forms send it too. Your own logged-in browser may lay prices out
differently from what the server sees: not checked.

**Hints.** Both sides compare public prices (policies exclude member prices);
a hint is dropped when your member price at the matcher is already at or
under what the policy would give.

**Delivery.** Member offers are structured (program id, free or free over
$X) and applied for your programs: Pulse Rewards free standard delivery over
$60 at Priceline. Kathmandu's two claims disagree ($5 on product pages, free
in its help centre): shown, not applied.

**Tests.** members.test.ts (join/leave round trip, no alert, member-price
drop alert, old-client visit, hints, Pulse delivery), API, readers, e2e.

**Tests.** 424 shared, 270 server, 17 extension, 19 web.

## Phase 30: unit prices (done 2026-12-06 Sydney time; Round 6 finished)

**Survey first.** `parseSize` was run over every fixture title, every search
fixture title and the live listing and find titles. Sizes in titles are
contents at Chemist Warehouse, Priceline, Petbarn and the auto stores' oils;
elsewhere they're capacities (Appliances Online washers, David Jones kettles,
The Good Guys air fryer), specs (Amazon "5G" TV box) or packs of hardware
(Scorptec switch 3-packs). So `contentsSize(domain, title)` reads sizes only at
those stores, fluids only at Repco/Supercheap/Autobarn, and never for a title
naming a container (bowl, tank, jerry can, cooler, kettle...). Only Petbarn
prints its own unit price ($1.18/100g on a 3 kg bag, which the title gives
too), so sizes stay title-only: no reader field, no migration.

**Parser** (shared/units.ts): weight and volume (kg→g, L→mL), multipacks both
ways ("12x405g", "100g x 48", "220g 6 Pack"), counts only with a word (tablets,
capsules, pack, pack of N...). Weight ranges ("10-25kg", "up to 10kg") are
removed first; two different sizes in one title give none.

**Shown.** `item.size` and find results' `size` from the API. A listing shows
"13 kg · $9.23/kg" from your price (marked "member" where it's a member
price); find results too. One base per product card and per find (per kg/L
once any size is 1 kg/1 L or more, else per 100 g/100 mL; counts each), the
kind most of them share. A product card with two or more sizes in stock says
"Cheapest per kg: $9.23 at Petbarn (13 kg)"; flagged listings count, since
two sizes usually have two barcodes and their flag is shown on the row.

**Live.** None of the 20 listings is at a contents store, so nothing shows yet.

**Tests.** 453 shared, 271 server, 17 extension, 20 web.

## Phase 32: sale-week checking (done 2026-12-06 Sydney time; Round 7 finished)

**Windows** (server/src/sales.ts, from phase 31): Boxing Day 23 Dec to 4 Jan
(Myer to 10 Jan 2027, published), Black Friday from 12 days before to 5 days
after (2026: 15 Nov to 2 Dec), EOFY 31 May to 30 June, Prime Day from the day
before Amazon's dates (seasons.ts), Amazon listings only. Local dates
(TIMEZONE); a store's own wider dates in `STORE_DATES`. seasons.ts keeps its
narrower windows for naming seasons from history.

**Checking.** `intervalHours()`: the sale rate (setting `sale_checking`,
default every 2 h, on) for a listing whose store has a sale on, else
CHECK_INTERVAL_HOURS; jitter at most an eighth of the interval. Used after
every check and failure. The scheduler's `pullIn()` (every 5 min, and on
saving the setting) brings next checks forward to the sale rate from the last
check when a sale starts; paused, browser-only and retrying listings are left
alone. The watchdog calls it stale after 3 sale intervals (6 h) during a
sale, 12 h otherwise.

**Alerts.** Drop and target alerts during a sale get a line naming it, with
"not its lowest, $189 on 3 Nov" when pricewatch has seen it cheaper (also
when it's "Lowest in 30 days"). The sale-start alert (salestart.ts): from
18:00 local, once per sale and year, listing what's cheaper than its last
reading before the sale's first day (up to 5, biggest first, member prices
marked); a day with nothing down sends nothing and it's tried the next day.
Never names a home store.

**Dashboard.** Banner on the product list: "Boxing Day sales: checking every
2 h until 4 Jan (Myer until 10 Jan)", or within 3 weeks of the next sale when
it starts. Settings → Sale-week checking: on/off, every 1 to 4 hours.

**Determinism.** `SALES=off` (config) turns the calendar off; test configs
use it so tests don't change with the date; sales.test.ts turns it on with
fixed Sydney times.

**Tests.** 453 shared, 282 server, 17 extension, 21 web.

## Phase 33: after-sale report (done 2026-12-06 Sydney time; Round 8 finished)

**Builder** (server/src/salereport.ts). For each sale's general window
(sales.ts) and every unpaused listing at its stores (Prime Day: Amazon
only), not flagged as maybe a different item: from price history (server and
browse readings, your price), on local dates, with the store's own window
(Myer to 10 Jan): the last price before the first day, the lowest during it
(the price in effect at the start counts, since history only records
changes) and the day first seen at it, the lowest before the sale, and the
price now. Verdict: new low (under anything before), matched an earlier low,
dropped, went up, no change, or added during the sale (no reading before).
"Cheaper now" when today's price is under the sale's low; "still on until"
for a store whose own dates run past the general end. Listings with no
reading before or during are left out.

**When.** `SaleReports.tick()` every minute: at or after 18:00 local the day
after the general end, or up to 3 days later if the server was down (so the
Black Friday 2026 report, due 3 Dec, wasn't built at this deploy: history
only starts on 2 Dec anyway). Stored once in settings (`sale_report:<id>-<year>`),
never rebuilt. One `sale_report` alert, only when something dropped: counts
and the best three, linking to the report page. Never names a home store.
Nothing with SALES=off.

**Dashboard.** Week page: "Past sales" (each report with its counts, and
when the next one comes); `#/sale/<id>-<year>`: the lines under each
verdict, linking to the products.

**Tests.** 453 shared, 286 server, 17 extension, 22 web.
