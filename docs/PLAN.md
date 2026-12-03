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
