# pricewatch plan

Approved 2026-12-02. A self-hosted price tracker: a Brave (Chromium MV3) extension
to add and view items, and a Docker Compose backend that checks prices 24/7 and
sends alerts to a self-hosted ntfy. Reached over Tailscale and the LAN only.

## Decisions

| Topic | Decision |
|---|---|
| Language | TypeScript everywhere, npm workspaces: `shared/`, `server/`, `extension/` |
| Extractors | `shared/` builds one self-contained IIFE (`dist/extractor.js`, `globalThis.Pricewatch`). The extension injects it with `chrome.scripting.executeScript`; the server injects it into Playwright pages with `page.evaluate` (not subject to page CSP). Same code, real DOM, both sides. |
| DOM rules | Layout-free APIs only (`textContent`, `getAttribute`, `querySelector`); `scripts/lint-dom.mjs` bans `innerText` & co. so happy-dom tests match live pages. A Chromium parity test runs the built bundle on every fixture. |
| Extension | MV3, plain Vite multi-page (popup, options, history), Chart.js bundled locally, inline-SVG sparklines in the popup |
| Server | Node 24 on `mcr.microsoft.com/playwright:v1.64.0-noble`, Fastify + zod, Node's built-in `node:sqlite` with plain SQL migrations (changed from better-sqlite3 in phase 2: no native module to compile, and the image has no compiler). TypeScript runs directly with Node's type stripping, so no server build step. npm `playwright` pinned to 1.64.0 to match the image. |
| Browser profile | Real Chrome UA, en-AU, Australia/Sydney, 1366×768; images/fonts/media blocked. No stealth plugins or captcha solving. |
| Scheduler | `next_check_at` per item (6 h ± 30 min jitter), per-domain queue (≥ 60 s + jitter between hits), concurrency 1 (max 2), Chromium launched per batch and closed when idle, 2 retries with backoff (30 s, 2 min) |
| Check status | `ok`, `price_not_found`, `blocked`, `timeout`, `nav_error`, `not_product` |
| Broken extractor | 3 failed checks in a row → one ntfy alert; resets after a success |
| Data | `groups`, `items` (every item in a group), `price_history` (rows on change), `checks` (every attempt), `alert_log`, `settings`. Integer cents, UTC. |
| Alerts | First server check sets the baseline (no alert). Drop % measured from the last alerted price (reference moves up on rises). ≥ threshold → high priority + tag; any drop → normal (if enabled). Back in stock = `out_of_stock` → `in_stock` only. Dedupe key = item + kind + value + causing history row. |
| Exposure | Ports bind to `127.0.0.1` by default (pricewatch 8096, ntfy 8097). Tailnet access through `tailscale serve` (HTTPS on ts.net); LAN access by setting `BIND_ADDR` to the LAN IP. README warns that Docker-published ports bypass UFW. |
| ntfy | In the same Compose file, auth off (tailnet/LAN only). Server publishes over the internal Compose network. Android app needs "instant delivery" (no Firebase) and the phone on Tailscale. |
| Extension permissions | `activeTab`, `scripting`, `storage`; server origin via `optional_host_permissions` when options are saved. No CORS opened on the server. Fixed `key` in the manifest so the extension ID (and saved settings) survive moving the folder. |
| Getting the extension to Brave | Brave runs on a Linux laptop on the tailnet, which has no SSH server, so the laptop pulls: `scripts/build-extension.sh` on the server, then `rsync <user>@<server>:…/extension/dist/` from the laptop. A version tag (`v*`) also attaches a zip to the GitHub release (`.github/workflows/extension-release.yml`). |
| Tailscale + LAN | One bind address (`BIND_ADDR`: 127.0.0.1 or the LAN IP) and `tailscale serve` pointed at that same address. Two port mappings were rejected: with the default 127.0.0.1 they'd collide. The LAN IP needs a DHCP reservation. |
| Location | None. Stores use the location they detect from the server's IP; stock is what the page reports (decided 2026-12-02 after the phase 2 findings). |
| Repo | Public, MIT. Commit and push after each phase. No tailnet names, IPs or emails in the repo. |

## Phases

1. **Extractors and tests.** Feasibility check of all five stores from the server, generic chain (JSON-LD → microdata → meta → heuristics), five site extractors, trimmed and scrubbed fixtures, tests (happy-dom + Chromium parity).
2. **Server API, database and scheduler.** Compose skeleton, full schema (groups included), REST API with API key, checker, scheduler, check log.
3. **ntfy alerts.** ntfy service in Compose, alert rules and dedupe, broken-extractor alert, debug endpoint to fire test alerts.
4. **Extension.** Options (server URL, API key, test connection), Track this page with confirm form, per-item settings, error states, popup sparklines, `history.html` single-store chart. Copy script + release zip.
5. **Product groups.** Suggestions (GTIN/EAN, model number, then title similarity), confirm/skip, merge/split, cheapest store highlighted, multi-store chart with legend, gaps and cheapest footer.
6. **Compose and README.** Final Compose (`BIND_ADDR`, healthchecks), `.env.example`, `tailscale serve` steps, full README.

## Round 2 (planned 2026-12-03)

More stores, target-price alerts, sale-pattern history and a web dashboard.
Same rules as round 1: one phase at a time, commit and push after each, stop
with "how to test".

### Store feasibility (probed 2026-12-03 from the server, honest profile)

| Result | Stores |
|---|---|
| Blocked (no stealth, so out) | Harvey Norman (Incapsula), Kogan + Dick Smith (403), eBay AU (403), Catch (captcha), Big W (HTTP/2 reset), Bing Lee (403 on products), Kmart (429 bot page, even one cold request) |
| Loads, generic reader already gets a price | Scorptec, Centre Com, Mwave, PLE, Umart, Appliances Online, Myer, Target, Costco, BCF, Anaconda (microdata), Rebel, Supercheap Auto, Chemist Warehouse |
| Generic false positives seen | Scorptec category and bundle pages, Umart "have Umart build it" service page: both read as products with a price |

### Decisions

| Topic | Decision |
|---|---|
| Stores | Site extractors for 13 stores the user picked: PC/tech (Scorptec, Centre Com, Mwave, PLE, Umart), home/department (Appliances Online, Myer, Target, Costco), outdoor/auto/sport (BCF, Anaconda, Rebel, Supercheap Auto). Each: store name, product-URL gating (category/bundle/service pages → `not_product`), main-product scoping, was-price, stock from the main buy button where JSON-LD lacks it. Chemist Warehouse and every other site stay on the generic reader. |
| Fixtures | One scrubbed fixture per store (two where in-stock/sale differ), through `tools/scrub.mjs`; grep each for postcodes/suburbs before committing. Costco: confirm the price isn't member-only before trusting it. |
| Target price | `items.target_price_cents` (NULL = off), set from the extension and dashboard. Alert `target` (high priority) when the price is at or below target and the item isn't out of stock. Fires once per crossing; re-arms when the price goes back above target. Also fires on the baseline check and right after the target is set if already under it. When one check makes both a drop and a target alert, send one notification (the target one, with the drop line in it). |
| Price stats | Computed from `price_history` (change rows), time-weighted: each price lasts until the next row, the last one until `last_ok_at`. Per item: lowest/highest/typical (time-weighted median) over 30/90/365 days and all time, days tracked, days at the current price, last time it was this low. |
| "Lowest in N days" | Only claimed when N days have been tracked; before that, "lowest since tracking began (N days)". Shown in drop/target alerts, popup and history page. Store "was" prices are shown but not trusted for "real sale" judgements. |
| Dashboard | Served by the server at `/` (static, built with Vite in the Docker build stage, reusing extension UI code with storage split out of `lib/api.ts`/`settings.ts`). Same-origin, so no CORS. API key entered once and kept in localStorage. Phone-friendly: list, groups, charts, stats, alert settings (incl. target), pause/delete, check now. |
| Add from dashboard | `POST /api/items` expects extracted data from the extension, so add `POST /api/extract` (server loads the URL with the checker, returns what it found) and the dashboard confirms before creating. Uses the per-domain queue. |

### Phases

7. **More stores.** 13 site extractors, fixtures, tests (happy-dom + Chromium parity), README store table with the blocked list.
8. **Target price alerts.** Migration, API field, alert rule + tests for the edge cases above, extension item settings.
9. **Sale-pattern history.** Stats module + tests, `GET /api/items/:id/stats` (and in item lists), stats in alerts, popup and history page.
10. **Web dashboard.** `POST /api/extract`, Vite dashboard served at `/`, shared UI code, Playwright e2e on a phone and desktop viewport, README.

## Round 3 (planned 2026-12-04)

Find the same product at other stores, a checker watchdog, automatic
backups, and a home-screen app for the dashboard. Same rules: one phase at a
time, commit and push after each, stop with "how to test".

Why: every live product was tracked at one store, so groups, the cheapest
badge and multi-store charts never had anything to compare. Finding the other
listings by hand was the missing step.

### Store search (probed 2026-12-04 from the server, honest profile, one search per store)

| Result | Stores |
|---|---|
| Search page loads, the right product is in the results | JB Hi-Fi (name, first result), Officeworks (name, first result), PLE (model number, only result), Myer, Target, Rebel (redirects to a brand page), Anaconda, Costco, Amazon AU (`/dp/` links) |
| Loads, results need a closer look (drawn by scripts, or my link filter missed them) | Bunnings, The Good Guys, Scorptec, Mwave, Appliances Online, BCF, Supercheap Auto |
| Wrong search URL guessed (404): find the real one | Centre Com, Umart |
| Not searched | Blocked stores (no change), and sites read by the generic reader (no known search page) |

No store blocked a search page. Each store still needs its own results reader,
written and checked against a live search in phase 11.

**Phase 11 result:** 17 of 18 stores searchable (all but Mwave). Real search URLs:
Scorptec `/search?q=`, Centre Com `/?q=`, Umart `/search.php?keywords=`, The Good
Guys `/search?q=`, Appliances Online `/search/<words>/`. See PROGRESS.md.

### Decisions

| Topic | Decision |
|---|---|
| Search adapters | Optional `search` on a site extractor: `url(query)` and `results(document)` → `{url, title, priceCents?}[]` (top 10, product URLs only, run through the store's own product-URL gating). Lives in `shared/`, runs in the server's Playwright page like extraction. Scrubbed fixture per store, happy-dom + Chromium parity tests, as for extractors. |
| Query | Model number (MPN) first, then barcode (GTIN) where the store's search accepts it, then a cleaned title (brand + model words, no colour/size filler). Falls back to the next query when a search finds nothing. |
| Matching | Search results are scored with the existing `match.ts` rules. The top 2 per store above a threshold are opened with the normal extractor (through the per-domain queue) to read GTIN, MPN, price and stock. Strong: same GTIN or MPN. Possible: similar name and same brand. Price over 2.5× or under 0.4× the product's price is flagged ("maybe an accessory or a bundle"). Variants (size, colour, capacity) in the names are flagged too. |
| Never automatic | Finding only suggests. The user ticks what to track, and it's added to the same product (group). Nothing is tracked or merged without a tap. |
| Which stores | The user picks in the find dialog; the default is remembered. First default: every searchable store except ones already in the product. Grouped as PC/tech, electronics/home, outdoor/sport, general (Amazon) so whole sections can be ticked or cleared. |
| Running it | A find is a background job (a few minutes: one search per store, plus up to 2 product pages per store), through the scheduler's per-domain queue and gaps, so it can't hammer a store or starve scheduled checks. Results are kept in the DB (`find_runs`, `find_results`) so you can leave and come back. One find at a time; a second one queues. |
| Finished | ntfy (normal priority): "Google TV Streamer 4K: found at 3 other stores, cheapest $149 at Officeworks". Tapping opens the results on the dashboard. Needs a new optional `PUBLIC_URL` (the dashboard address) in `.env`; without it, no tap link. |
| Where | Dashboard: "Find at other stores" on a product card, results view with tick boxes. Extension popup: the same button opens that dashboard page. No re-searching on a schedule this round. |
| Watchdog | Runs every 15 min inside the server. "pricewatch is unwell" (high priority, once) when: no successful check for 12 h while items are due, Chromium fails to start, or ≥ 80 % of the last 6 h's checks failed across 3 or more stores. Per-item "broken" alerts are held while it's unwell (one alert, not nine). "pricewatch is working again" when checks recover. State on `/api/status` and a dashboard banner. |
| Not covered | If the pricewatch container itself is down, nothing inside it can alert. Docker restarts it (`restart: unless-stopped`, healthcheck). An outside uptime check is left out on purpose. |
| Backups | Nightly at 03:30 (Australia/Sydney) using `node:sqlite` `backup()`, the same safe copy as `scripts/backup.sh`. Written to `/backups`, mounted from `./backups` on the host (gitignored). Keep the newest 14 (`BACKUP_KEEP`). A failed backup sends an alert. Last backup time on `/api/status` and the Alerts tab. `scripts/backup.sh` stays for manual copies. |
| Home-screen app | `manifest.webmanifest` (name, `display: standalone`, `start_url /`, theme colours for light and dark), PNG icons 192/512 plus a maskable one, made from `icon.svg` and committed. No service worker (no offline mode: offline shows the "Couldn't reach pricewatch" screen). Works from the Tailscale `https://` address; the LAN `http://` address can't be installed (browsers need https), and the README says so. `<meta name="theme-color">`, `apple-touch-icon` for iPhones. |

### Phases

11. **Store search adapters.** Search for the 18 supported stores where it works (real search URLs for Centre Com and Umart; a results reader per store), product-URL gating on results, scrubbed fixtures, tests. Stores whose search can't be read reliably are listed as "not searchable" instead of guessed.
12. **Find at other stores.** Query building, scoring and confirm-by-extraction, background find jobs on the domain queue, `find_runs`/`find_results` (migration 4), API (`POST /api/groups/:id/find`, `GET /api/finds/:id`), dashboard find dialog and results with tick boxes, popup button, ntfy "found" alert with `PUBLIC_URL`. Unit tests for scoring and flags; e2e with fake store pages.
13. **Watchdog and automatic backups.** Health rules and alerts, held broken-alerts, `/api/status` health, dashboard banner; nightly backups with rotation, `./backups` mount, failure alert, README restore steps. Tests with a fake clock.
14. **Home-screen app.** Manifest, icons, meta tags, a test that the manifest and icons are served, README. Checked on Android over the Tailscale address.

## Round 4 (planned 2026-12-05)

Keep the extension current without anyone remembering to, let ordinary
browsing feed prices in (including stores that block the server), and make
the data say more: price-match hints, re-finding other stores on a schedule,
a weekly summary, sale-season predictions, and the health warning in the
popup. Same rules: one phase at a time, commit and push after each, stop
with "how to test".

Why: the laptop's extension was stale during phase 7 testing (the rsync pull
is easy to forget), eight big stores can't be checked by the server at all,
and finds and history are only looked at when someone opens the dashboard.

### Decisions

| Topic | Decision |
|---|---|
| Extension updates | Chosen by the user (2026-12-05): a laptop helper. The server image builds the extension and serves it at `/extension/build.json` (build id, version, sha256, size) and `/extension/pricewatch-extension.tar.gz`, open without the API key (it's the public repo's code, nothing secret). A one-time installer (`/extension/install.sh`, also in the repo) puts `pricewatch-extension-update` in `~/.local/bin` with a systemd **user** timer (every 15 min and at login; no root): it downloads a new build, checks its sha256, unpacks beside the folder and swaps it in. The extension (new background service worker) re-reads its own `build.json` from disk every 15 min (`chrome.alarms`) and calls `chrome.runtime.reload()` when the build id changed. Same unpacked folder, same extension ID, settings kept. The build id is baked into the bundle at build time. Brave's native update (signed CRX + policy) was rejected: the old private key wasn't kept, so it would mean a new ID. |
| Out of date | The popup compares its build with the server's. Behind for more than an hour: "Your extension is out of date: is the updater running?" with the install command. So a broken helper is noticed too. |
| Popup health | The popup shows the watchdog's "pricewatch is unwell" (red, with the reason) and a failed last backup (yellow), like the dashboard. |
| Browsing updates | When you open a tracked product page in Brave, the extension reads it with the same extractor and sends what it saw (`POST /api/items/:id/observe`). Needs host permission for those stores: asked per store from the popup/options ("Let pricewatch read prices on the stores you track"), never all sites. Recorded as price history with source `browse` (counted in stats and charts like server checks). Alerts: a drop seen while browsing alerts like a server-seen drop, so the next server check doesn't alert it again (same dedupe). At most one observation per item per 10 minutes. |
| Browse-only stores | Listings at stores that block the server (Harvey Norman, Kogan, Dick Smith, eBay, Catch, Big W, Bing Lee, Kmart: the list from round 2) can now be added from the extension, as **browse-only**: no server checks (so no "broken" alerts or failed checks), prices only from your visits. The listing shows "updated when you visit · last seen 3 days ago". Any listing can be switched to browse-only by hand. |
| Price-match hints | A table of AU stores' price-match / price-beat policies (which stores, how much, conditions such as "in stock, identical item, not marketplace sellers"), each with its source page and the date checked; researched from the stores' own policy pages, not guessed. A product's listing shows "Officeworks beats this by 5%: show them $149 at JB Hi-Fi" when a competitor in the same product is cheaper, in stock, and passes the policy's rules. Drop and target alerts add the line when it applies. Policies change: the table carries a checked date and the README says it's a hint, not a promise. |
| Automatic re-search | Every 30 days (`FIND_EVERY_DAYS`, 0 = off) each product is searched again at the stores it isn't at, with the remembered store ticks. At most one automatic find per night, between 01:00 and 05:00 local, oldest first, through the usual queue. Alert only when something new turns up ("Found at 2 more stores"); a quiet re-search leaves just the results page. A product can opt out ("Don't search again automatically"). |
| Weekly summary | Sunday 18:00 local (`SUMMARY_DAY`, `SUMMARY_TIME`, `SUMMARY=off`). One normal-priority ntfy alert: what's at its lowest (90 days / since tracking), drops this week, what's back in stock, listings failing, new finds, and the health line. Tap opens a summary page on the dashboard (`#/summary`, also reachable any time). Skipped when there's nothing to say. |
| Sale-season predictions | From each listing's own history only: once it has at least a year of history, or has dropped at the same time of year twice, "usually cheaper in late November" (and which event: Click Frenzy, Black Friday, Boxing Day, EOFY in June, Amazon Prime Day in July, from a dated calendar). Shown in the stats and the weekly summary when an event is within 3 weeks. Until there's enough history, nothing is claimed (no generic "Black Friday is coming" filler). Most listings will say nothing for months: that's expected. |

### Phases

15. **Extension updates and popup health.** Extension built into the server image, `/extension/*` endpoints, packing with a build id, laptop installer and updater (user timer), background worker that reloads on a new build, popup out-of-date notice, popup health and backup banners. Tests: packing and endpoints, the updater script against a local server (download, sha256 mismatch refused, swap), the reload rule, popup banners.
16. **Price updates from your own browsing.** Per-store permission flow, observe endpoint (migration 5: browse-only flag, source `browse`), stats/charts counting browse points, browse-only listings and blocked stores, dedupe with server alerts. Tests with fake pages in the extension e2e.
17. **Price-match hints.** Policy research from the stores' own pages (dated, linked), the rules, hints on listings, in alerts and on the dashboard.
18. **Automatic re-search.** Scheduler for finds (night window, one per night, oldest first), opt-out per product, "new stores found" alert only on news.
19. **Weekly summary.** Content rules, schedule, ntfy alert, `#/summary` page.
20. **Sale-season predictions.** Event calendar, per-listing seasonal detection with the history thresholds, stats/summary lines. Tests with synthetic multi-year histories.

## Round 5 (planned 2026-12-06)

Chosen by the user (2026-12-06): wrong-product warnings, Amazon seller and
stock, price drop after you buy, and more stores. Same rules: one phase at a
time, commit and push after each, stop with "how to test".

Why: the live Sony WH-1000XM6 product holds two Myer WH-1000XM5 listings
nobody noticed; Amazon listings read stock "unknown" and can't say who sells
them, which blocked a real price-match hint (Google TV Streamer) and leaves
an "if Amazon AU sells it" caveat on others; nothing helps after you buy,
though most stores take change-of-mind returns or have a price guarantee
for a while; and there are popular stores the server can read that it
doesn't know yet.

### Store feasibility, first pass (2026-12-06 from the server, honest profile, home page only)

| Result | Stores |
|---|---|
| Blocked | Woolworths (403 Access Denied), Baby Bunting (403), Computer Alliance (Cloudflare "Just a moment") |
| Home page loads | Chemist Warehouse, Priceline, Dan Murphy's, Coles, Kathmandu, Macpac, Repco, Autobarn, Mitre 10, Total Tools, Sydney Tools, David Jones, Spotlight, IKEA, Temple & Webster, EB Games, Petbarn, MSY, Camera House, Ted's Cameras |
| Gone | The Games Men (no DNS) |

A home page isn't a product page: phase 24 checks product pages and search
for each before anything is built.

### Decisions

| Topic | Decision |
|---|---|
| Wrong-product warnings | A listing whose barcode or model number conflicts with the rest of its product (pricematch `identity()`: different barcodes, different model numbers, or titles naming two models of one family) is flagged "May be a different item" with the reason ("WH-1000XM5 here, WH-1000XM6 on the others") on the popup and dashboard, with **Separate** and **It's the same product** (stored per listing; asked again only if its barcode or model number changes). With two listings that disagree, both are flagged. Until resolved, a flagged listing doesn't count for "Cheapest"/"from $X", hints or compare. Also: the add form and find results warn before a conflicting listing joins a product, and the weekly summary lists flagged listings under "Check these". |
| Amazon seller and stock | Read Amazon AU's buy box: who ships and who sells ("Amazon AU" vs a marketplace seller's name) and availability ("In stock", "Only 3 left", "Usually dispatched within…", "Currently unavailable", no buy box → "See all buying options"). Stored per listing (`seller`, `marketplace` from phase 17). Fixes the two live Amazon listings reading "unknown". Price-match hints drop the "if Amazon AU sells it" caveat when it does, and skip a marketplace seller where the policy excludes them. Shown as "Sold by …" on the listing. Myer's and Target's marketplace labels are checked the same way if their pages show them. Fixtures scrubbed of the IP-guessed delivery suburb. |
| Price drop after you buy | **I bought this** on a listing: price paid (defaults to the current price), date (today), at that store. The stores' own pages are read for what they offer after a purchase: change-of-mind return windows and post-purchase price guarantees (days, conditions, how to claim), dated and linked like the price-match table. When that listing's price drops below what you paid inside the window, a high-priority alert: "Down $39 since you bought it on 3 Dec. Officeworks takes change-of-mind returns for 30 days (until 2 Jan): [conditions]". A cheaper price at another store is mentioned only where the store's policy covers matching after purchase. No window known: still alerted, saying the store's policy wasn't found. Bought listings show "Bought for $418 on 3 Dec · returns until 2 Jan"; the weekly summary gets "Since you bought". After the window, the purchase is kept (history) and the listing can be paused with one tap. |
| More stores | Phase 24 probes product and search pages of the stores that loaded (one product, one search each, honest profile; JSON-LD/microdata present? price and stock read by the generic reader? search results readable?) and reports a table; the user picks. Phase 25 builds the picked ones like round 2/3: site extractor where the generic reader isn't enough, search adapter, scrubbed fixtures, price-match policy + competitor traits from each store's own pages, README store table. Blocked stores stay out (no stealth). |

### Phases

21. **Wrong-product warnings.** Conflict check per product (reusing `identity()`), `items.identity_ok` (migration), API fields, popup/dashboard warning with Separate / Same product, cheapest/hints/compare leave flagged listings out, warnings when adding and tracking from finds, summary "Check these". The two live Myer listings should be flagged.
22. **Amazon seller and stock.** Live captures of Amazon AU pages (sold by Amazon, by a marketplace seller, low stock, unavailable, no buy box), extractor changes, `items.seller`, hints use it, "Sold by" in the UI; Myer/Target marketplace labels if present.
23. **Price drop after you buy.** After-purchase policy research (own pages, dated), `purchases` table, I bought this (popup, dashboard), the alert, window display, summary section, pause after the window.
24. **More stores: probe.** Product + search probe of the ~20 stores that load, report table, the user picks.
25. **More stores: build.** Extractors/search adapters/fixtures/policies for the picked stores, tests, README.

### Phase 24 result: more-stores probe (2026-12-06, from the server, honest profile)

One search and one product page per store (probe scripts in
~/.cache/pricewatch-research/stores). "Reads" = pricewatch's own reader got
the price and stock from the page's structured data, not a guess.

| Store | Product page | Search |
|---|---|---|
| Chemist Warehouse | Reads (JSON-LD) | Own search box → results page, 20 products |
| Priceline | Reads (JSON-LD) | /search/<query>, 36 products |
| Kathmandu | Reads (JSON-LD) | /search?q=, 28 products |
| Macpac | Reads (microdata) | /search/go?q=, 12 products |
| Repco | Reads (JSON-LD, barcode) | Search jumps to a category, 39 products |
| Autobarn | Reads (JSON-LD, part number) | /ab/search?text=, 20 products |
| Sydney Tools | Reads (JSON-LD, model number) | /search?q=, 80 products |
| David Jones | Reads (JSON-LD) | /search?q= loads; product-link shape still to work out |
| Spotlight | Reads (microdata, barcode) | /en-au/search?q=, 18 products (pages answer HTTP 202) |
| IKEA | Reads (JSON-LD, article number) | /au/en/search/?q=, 78 products |
| Petbarn | Reads (JSON-LD) | /catalogsearch/result/q/<query>, 30 products |
| MSY | Reads (JSON-LD and microdata) | /search.php?keywords=, 21 products |
| Camera House | Reads (JSON-LD) | /catalogsearch/result/?q=, 35 products |
| Ted's Cameras | Reads (JSON-LD, barcode, model number) | /search?q=, 59 products |
| Coles | Blocked (Incapsula "Request unsuccessful") | Search page loads |
| Dan Murphy's | Blocked (Cloudflare "you have been blocked") | Category page loads |
| Mitre 10 | Blocked (Cloudflare challenge) | Search page loads |
| Total Tools | Blocked (Cloudflare challenge) | Search page loads |
| Temple & Webster | Blocked (Cloudflare challenge) | Search URL not found |
| EB Games | Blocked (Cloudflare challenge) | Search page loads |

Blocked stores could still be tracked browse-only (prices from your own
visits, phase 16), as Harvey Norman and the other blocked stores are.
Not checked yet: each store's price-match policy and after-purchase terms
(phase 25 reads them for the picked stores). One product per store is thin
evidence: phase 25 captures a few more before relying on a reader.
Waiting for the user's pick.

## Round 6 (planned 2026-12-06)

Chosen by the user (2026-12-06): delivery costs, member prices for the
programs you've joined, a home store per chain, JB Hi-Fi's policy and bad
titles, and unit prices. Not chosen: sale-week checking, faster finds,
buttons on phone alerts. Same rules: one phase at a time, commit and push
after each, stop with "how to test".

Why: comparisons and price-match hints ignore delivery, though almost every
policy read in phases 17 and 25 counts "price including delivery", and on
cheap items (cables, staplers) delivery decides the cheapest store. Phase 25
reads member prices at eight stores and throws them away, even where the
user is a member. Repco's stock is unknown without a chosen store, and
click-and-collect stock at the user's own stores isn't shown anywhere. JB
Hi-Fi, one of the most tracked stores, gets no price-match hints because its
policy page was never found, and two live titles read badly
("Homet" at au.tommy.com, an Amazon title ending "/Audio and HiFi/"). The
new pharmacy and pet stores sell things in sizes, where the price per kg or
per 100 mL is what matters.

### Decisions

| Topic | Decision |
|---|---|
| Your location | One private setting on the server: postcode and suburb, set on the dashboard's settings page (done in phase 26). **Never sent to any store** (the user, 2026-12-06): pricewatch uses it only on the server, for example to pick the right row of a store's published delivery-zone table. Never written to the repo, fixtures, logs or alerts; scrub tests stay, and fixture captures keep the Sydney 2000 placeholder. |
| Home store per chain | Chosen by the user (2026-12-06): **Repco, Officeworks, IKEA, and Supercheap/BCF/Rebel**, the four verified in phase 26. You pick each store on the dashboard from the chain's stores in your state (no distances: finding the nearest would mean sending your postcode). The server then sets the chain's own store cookie (Officeworks and IKEA with the store's postcode, never yours). Stock reads "at <store> · online" in the dashboard; alerts never name the store (ntfy has no auth). Other chains: no home store; where a store picks one from the server's IP, readers report online stock only, not the guessed store's. |
| Delivery costs | Each store's standard delivery rules from its own pages, dated and linked like the policy tables: flat fee, free over $X, free click-and-collect, fees by postcode zone where the store publishes the table (worked out on the server). pricewatch never opens a cart or checkout and never enters a postcode on a store's site, so fees only given by a postcode quote (Appliances Online, Supercheap's delivery options, Amazon's per-address dates) say "delivery not known" unless the store also publishes the rule. A listing shows "+$9.95 delivery (free over $99)" or "free click & collect"; the product card and compare can sort "with delivery"; price-match hints use the competitor's price with delivery where the policy counts it. |
| Member prices | Readers keep the member price they see (Kathmandu, Macpac, Petbarn Friends for Life, Spotlight VIP, Repco Rewards, Priceline Pulse, Anaconda Club, Rebel Active) alongside the price everyone pays, in history too. The user lists the programs they're in (asked at the start of that phase; paid ones like Spotlight VIP marked as paid). For those stores "your price" is the member price: drops, targets, cheapest and the weekly summary use it, labelled "member price". Price-match hints keep using the public price (policies exclude member prices). |
| Unit prices | Size from the page or title (kg, g, L, mL, packs, counts), or the store's own "$0.92/100g". Shown as "$1.35/100 g" on listings, the product card and find results; finds already flag other sizes, and now show which is cheaper per unit. No unit price when the size can't be read: never guessed from the image or description. |
| JB policy and titles | Look again for JB Hi-Fi's price-match page (help centre, terms, sitemap, a page's footer from the browser if the server can't). If found, add it like the others; if not, say so. Fix the two bad titles at their source (generic title picking; Amazon's breadcrumb tail) with fixtures. |

### Phases

26. **Probe, JB policy and titles.** Location setting (private). For every supported store: can the server choose a store honestly (and how), and where are the delivery rules (fee, threshold, click-and-collect, postcode zones)? Report table; the user confirms which home stores to pick. JB Hi-Fi policy search, the two title fixes.
27. **Home store per chain.** Repco, Officeworks and Supercheap/BCF/Rebel (IKEA dropped in phase 27: its site overwrites any store cookie with the one nearest the server's IP): store lists per chain (your state), pick on the dashboard, the chain's cookie set on checks; the readers read store stock where the page has it, Repco stock, UI ("at Parramatta · online"), alerts unchanged except back-in-stock says where.
28. **Delivery costs.** (Done 2026-12-06: published rules only; per-item fees on product pages, such as Repco's delivery tab and Amazon's per-item line, left for later.) Delivery rules table (dated, linked), with-delivery prices on listings, cards and compare, hints with delivery where the policy counts it, README.
29. **Member prices.** (Done 2026-12-06.) Ask which programs; member price field in readers and history (migration), "your price" in drops, targets, cheapest, summary; hints unchanged.
30. **Unit prices.** (Done 2026-12-06. Round 6 finished.) Size parsing with fixtures from the pharmacy, pet and outdoor stores; unit prices on listings, cards and find results.

### Phase 26 findings (2026-12-06)

Probed from the server: one product page per store (all 32), then the store
picker by hand for the chains that show store stock, always with the Sydney
placeholder postcode 2000, never yours. "Verified" means choosing another
store changed what the page says.

| Store | Store stock on the product page | How a store is chosen | Verified | Delivery (headline on the page; rules read in phase 28) | Postcode needed? |
|---|---|---|---|---|---|
| Repco | Nothing without a store; with one: "My Store · In Stock · collect tomorrow", nearby stores | Cookie `repco-au-myStore` = store id (`AU_007`); its store finder gives ids | **Yes** (cookie alone works) | No headline; same-day delivery within 5 km of the store | No |
| Officeworks | Collect quantity and dates for the store | Cookies `OW_STORE_*` (store code `W253`); availability is read per store and postcode | **Yes** | Free metro delivery over $65 | The store's own postcode works |
| IKEA | "In stock in IKEA Tempe", click and collect there | Cookie `nav_state`: postcode and store id | **Yes** | Delivery & collection options page | The store's own postcode works |
| Supercheap Auto (BCF, Rebel: same platform) | "(Your store) In Stock", nearby stores with stock | Cookie `preferredStore_<site>` on the www host, with the geo-lookup flags set | **Yes** (Supercheap; BCF and Rebel not separately) | BCF free over $120 (not bulky), Rebel free over $150; Supercheap asks a postcode | For delivery options |
| Bunnings | Per-store stock after choosing | Store picker | **No: its stock request is refused (403) from the server** | Free delivery on eligible tool orders over $99 | For a delivery estimate |
| Chemist Warehouse | "Select your location to check stock" | Picker (`selectedStore` in local storage) | No (the picker didn't open for the server) | Shipping & delivery help page | – |
| Priceline | "Click & Collect at / Standard Delivery to: set your location" | Picker | No | Free standard delivery over $60 for members | For delivery |
| Autobarn, Camera House, Macpac, The Good Guys, PLE, Scorptec, Umart, MSY | A "set / select your store" control (PLE: "In stock at 4 stores") | Picker; Umart/MSY `region_*` cookies | No (pass 1 only) | Autobarn and Scorptec shipping pages; Camera House free over $99; Macpac free over $100; Good Guys help centre; PLE shipping guide; Umart/MSY delivery help | – |
| Centre Com, Ted's Cameras | Every store's stock listed on the page | None needed: pick yours from the list | n/a | Centre Com: shipping page, free with its club; Ted's free over $500 | No |
| Myer | None shown to the server | A store is kept in local storage | No | Payment & delivery page | – |
| JB Hi-Fi | None shown to the server | – | – | Delivery options help page | – |
| Amazon AU, Mwave, Kathmandu, David Jones, Target, Petbarn, Sydney Tools, Appliances Online, Costco, Anaconda, Spotlight | None | – | – | Amazon per item on the page; Mwave free, no minimum; Kathmandu $5 for members; David Jones free on appliances over $100; Sydney Tools free over $99; Anaconda and Spotlight free over $120; Costco online prices include delivery; Appliances Online by postcode | Appliances Online, Amazon (delivery by postcode) |

Also found:
- **Many stores already pick a store or postcode from the server's IP
  address**, with no input from us (Supercheap, BCF, Rebel, IKEA, Officeworks,
  Myer, Bunnings, Petbarn, Sydney Tools, Appliances Online). So some stock
  readings today may be stock at a guessed store, not online stock. Phase 27
  checks which readers take stock from "In stock at …" text and pins either a
  chosen store or a neutral default.
- Alerts mustn't name your store (ntfy has no auth: a store name is an
  approximate location). The dashboard can.
- "Nearest store" needs a distance: store finders give it, but only for a
  postcode sent to them. Without sending yours, phase 27 lists the chain's
  stores in your state to pick from.
- JB Hi-Fi: no written price-match policy anywhere on its site (660 pages in
  its sitemap, help pages, terms of sale), but every product page says "Seen
  it cheaper? Ask for a JB Deal!" (live chat, 13 52 44). Recorded as *may
  match*, with no known conditions.
- Titles: the au.tommy.com "Home" was a breadcrumb inside the page's Product
  microdata (fixed: only the product's own properties count). The Amazon
  "/Audio and HiFi/" is Amazon's own product title, in the title element, the
  page title and image text alike, so the reader is unchanged; rename the
  listing (renames now stick).


## Round 7 (planned 2026-12-06)

Chosen by the user (2026-12-06): **sale-week checking** only. Not chosen:
buttons on phone alerts, back-in-stock watch, search watch, per-item
delivery fees, faster finds, price history export, loose ends (Tommy store
name, Kathmandu member delivery, Supercheap member price, a weekly reader
self-check). Same rules: one phase at a time, commit and push after each,
stop with "how to test".

Why: listings are checked every 6 hours. During the big sales, prices move
within hours: a Boxing Day price can start online on the 24th or 25th, and a
doorbuster can sell out before the next check. Boxing Day is about three
weeks away. The calendar already exists (seasons.ts: EOFY, Prime Day, Black
Friday, Boxing Day; Click Frenzy left out), but it is used only for season
notes, not for checking.

### Decisions

| Topic | Decision |
|---|---|
| Sale dates | The general calendar from seasons.ts, plus each tracked store's own start and end where the store or its press releases publish them (for example an online Boxing Day sale starting on the 24th or an Amazon Boxing Day week starting earlier), dated and linked like the policy tables. Unpublished store dates fall back to the general window; nothing is guessed. |
| Checking during a sale | Listings at a store whose sale is on (plus the day before it starts) are checked more often: default every 2 hours instead of 6, still within the per-store gap and jitter, never for paused or browser-only listings. The phase 31 report gives the load per store; the user confirms the interval. A setting turns sale-week checking off or changes the interval. The watchdog expects the faster rate during a sale. |
| Telling you | The dashboard says "Boxing Day sales: checking every 2 h until 3 Jan". Drop and target alerts during a sale name it ("Boxing Day sales") and say whether the price is really the lowest pricewatch has seen, or only back to an earlier low. One sale-start alert per sale, only when something you track has already dropped ("Boxing Day sales: 3 of your listings are down, biggest −25% at JB Hi-Fi"); otherwise nothing. Alerts never name the home store. |

### Phases

31. **Sale dates: research.** For every store with a tracked listing (Amazon AU, Bunnings, Centre Com, JB Hi-Fi, Myer, Officeworks, Scorptec, The Good Guys, Tommy) and the other supported stores: last year's and this year's Boxing Day, EOFY and Black Friday start and end, online and in store, from the store's own pages or press releases. Report table, check load at 2-hourly checks per store, the user confirms the interval.
32. **Sale-week checking.** (Done 2026-12-06. Round 7 finished.) Per-store sale windows (seasons.ts), faster scheduling during them, the setting, the dashboard note, sale names and "real low?" in alerts, the sale-start alert, watchdog, tests, README. Round 7 finished.

### Phase 31 findings: sale dates (2026-12-06)

Primary sources only for store dates (the store's own page or press release;
read 2026-12-06). Press coverage is listed only where it is the sole record.

| Store | Boxing Day | Black Friday | Source |
|---|---|---|---|
| Myer | 2025: 26.12.25 to 01.01.26 in store and online, **online pre-access from 24.12.25**. 2026: in store from Sat 26 Dec, ends Mon 10 Jan 2027 (online pre-access not stated) | (not checked) | investor.myer.com.au media release "Boxing Day at Myer 2025"; myer.com.au/content/boxing-day-sale |
| Amazon AU | No Amazon announcement for 2025 or 2026. Press coverage only: 2025 opened at noon 24 Dec | 2026: midnight AEDT 17 Nov to 11:59 pm AEDT 30 Nov | aboutamazon.com.au "When is Black Friday 2026"; Tom's Guide and TechRadar AU (Boxing Day 2025) |
| Officeworks | None found | 2026: "from 16 November" (no end given; OnePass offer until Wed 2 Dec) | officeworks.com.au media release, Black Friday 2026 |
| JB Hi-Fi | No dates ("kicks off the second the leftovers hit the fridge") | 2026: on to Cyber Monday 30 Nov; extended store hours 23 to 30 Nov | jbhifi.com.au/pages/boxing-day-sale, /pages/black-friday-sale |
| Appliances Online | 2025: 26/12/25 to 04/01/2026; 2026 "most likely" 26 Dec | (not checked) | appliancesonline.com.au/promo/boxing-day |
| Target | "start a few days before December 26th" (no dates) | (not checked) | target.com.au/boxing-day-sale |
| The Good Guys | None on its pages | 2026 page says ended; no dates verbatim | thegoodguys.com.au/black-friday |
| Bunnings, Centre Com, Scorptec, Tommy | None found | None found | - |

What it means: Boxing Day starts online before the 26th at the stores that
say (Myer and Amazon on the 24th, Target "a few days before") and runs into
early January (Appliances Online to 4 Jan, Myer to 10 Jan). Black Friday
sales now start 10 to 11 days before Black Friday (Officeworks 16 Nov,
Amazon 17 Nov 2026) and run to Cyber Monday or a little after (Officeworks to
2 Dec). seasons.ts's Black Friday window (4 days before to Cyber Monday) is
right for naming a season from history but too narrow for checking.

Load: 20 unpaused, server-checked listings at 9 stores; checks take 3 to 14 s
on average (Amazon 9 s, JB 14 s). Every 2 hours: 240 checks a day instead of
80, about 32 minutes of checking; Amazon (5 listings) one check per ~24 min,
far inside the 60 s per-store gap.

**Decided by the user (2026-12-06):** every **2 hours** during a sale, for
**Boxing Day, Black Friday, EOFY and Prime Day (Amazon listings only)**.
Checking windows (from the day before the widest published start):

| Sale | Faster checking | Stores with their own dates |
|---|---|---|
| Boxing Day | 23 Dec to 4 Jan | Myer to 10 Jan (published for 2026) |
| Black Friday | The Monday 11 days before Black Friday, minus a day, to 2 days after Cyber Monday (2026: 15 Nov to 2 Dec) | Amazon from its published start where announced |
| EOFY | 31 May to 30 June | - |
| Prime Day | Amazon's announced dates (seasons.ts) minus a day; Amazon listings only | - |

## Round 8 (planned 2026-12-06)

Chosen by the user (2026-12-06): **after-sale report** only. Not chosen:
buttons on phone alerts, back-in-stock watch, search watch, per-item
delivery fees, faster finds, price history export, loose ends. Same rules:
one phase at a time, commit and push after each, stop with "how to test".

Why: Round 7 checks faster during sales and alerts as prices drop, but
nothing says afterwards how the sale went: which listings really hit a new
low, which only returned to an earlier price, which didn't move, and whether
anything is cheaper now than during the sale. That's what tells you whether
the next Boxing Day is worth waiting for, for each thing you track.

### Decisions

| Topic | Decision |
|---|---|
| When | One report per sale (Boxing Day, Black Friday, EOFY, Prime Day), at 18:00 local on the day after the sale's general window ends (Boxing Day: 5 Jan). Stores whose own dates run longer (Myer to 10 Jan) are included, marked "still on until 10 Jan". Prime Day: Amazon listings only. |
| Per listing | From price history (server checks and browser visits; your price, so member prices where they apply, marked): the price just before the sale (last reading before its first day), the lowest during it and when, and the price now. A verdict: **new low** (under anything seen before the sale), **matched an earlier low**, **dropped** (cheaper than just before, not a low), **no change**, or **went up**; plus "cheaper now than in the sale" where it is. Listings flagged as maybe a different item are left out, as in the weekly summary; listings added during the sale say "added during the sale" with no before price. |
| Where | A dashboard page per report (Week tab, "Past sales": Boxing Day 2026, …), kept for later sales to compare. Each product line links to the product. One alert per report, only if anything dropped: "Boxing Day sales: 3 new lows, 2 back to earlier lows, 6 no change" with the best three, linking to the page. Never names a home store. |

### Phases

33. **After-sale report.** (Done 2026-12-06. Round 8 finished.) Report builder from history and sales.ts windows, stored per sale and year (so it doesn't change later), the alert at 18:00 the day after, the dashboard page and list under Week, tests with fixed Sydney dates (SALES on), README. Round 8 finished.
