# pricewatch

A self-hosted price tracker for Australian stores, made of three parts:
- A Brave/Chromium extension: add the page you're on, set alerts, and see price history across stores.
- A small Docker Compose server: checks every item a few times a day.
- Alerts sent to your phone through your own [ntfy](https://ntfy.sh).

It's built to stay on your own network: your LAN and/or [Tailscale](https://tailscale.com), never the public internet.

| Popup: one product, several stores | Adding a page that's already tracked elsewhere |
|---|---|
| ![Popup listing a product sold by two stores, the cheapest highlighted](docs/screenshots/popup-group.png) | ![Confirm form suggesting the same product by barcode](docs/screenshots/popup-suggest.png) |

![Price history: one stepped line per store, with a tooltip listing every store's price that day, cheapest first](docs/screenshots/history-light.png)

<sub>Screenshots come from the end-to-end tests and use test data (`extension/test/.shots/` after `npm test -w extension`).</sub>

## Features

- **Track this page.** The extension reads the title, price, "was" price, stock, image and canonical URL, and you confirm before anything is saved.
- **Stores:**
  - Site-specific extractors for 18 Australian stores (table below).
  - Any other shop works through schema.org JSON-LD, then microdata, OpenGraph tags and heuristics.
- **Prices from your browsing.** When you open a tracked product's page in Brave, the extension reads it and sends the price to your server, like a check (at most once per listing every 10 minutes). Stores that block the server can be tracked this way only: their listings are **browse-only**. See [Prices from your browsing](#prices-from-your-browsing).
- **Checks:**
  - Every 6 h ± 30 min, in headless Chromium.
  - At least 60 s between requests to the same store.
  - Retries with backoff, and every check is logged.
- **Alerts (ntfy):**
  - Any drop: normal priority.
  - A drop of your threshold or more: high priority 💸.
  - Back in stock.
  - Target price 🎯 (optional, per listing): high priority when the price is at or under your target and it's in stock. Once per crossing: it fires again only after the price has gone back above the target. If it's already under when you set the target, you get the alert straight away. A check that is both a drop and the target sends one alert, with the drop in it.
  - A listing that has failed 3 checks in a row: one alert.
  - pricewatch itself in trouble (nothing checked for 12 h, Chromium won't start, most checks failing at several stores): one high-priority alert, and "working again" when it recovers. See [When pricewatch itself is in trouble](#when-pricewatch-itself-is-in-trouble).
  - A failed nightly backup.
  - Each alert shows the old price, new price, % change and store. Tapping it opens the product, and the same change never alerts twice.
- **Product groups:**
  - When you add a page, pricewatch suggests the product you already track at another store. It matches by barcode, then model number, then similar name.
  - Merge, move or separate listings by hand.
  - The popup shows the cheapest store for each product.
- **Find at other stores:**
  - For a product you track at one store, pricewatch searches the others for it: by model number first, then barcode (at the stores whose search takes one), then a cleaned-up name.
  - The best matches are opened to read their barcode, model number, price and stock. Each is marked **Same barcode**, **Same model number** or **Similar name** (same brand). Far-off prices ("an accessory or a bundle?"), other sizes or colours, ex-demo or refurbished listings, and pages that wouldn't open are flagged.
  - You pick the stores (whole sections at once); unticked stores stay unticked next time.
  - Ticked by default: PC and tech, Electronics and home, Outdoor and sport, Cameras and General. Narrow sections (Health and beauty, Pets, Auto parts, Tools, Craft and sewing, Furniture) start unticked unless the product is already listed at one of their stores, so a find for a graphics card doesn't search a pet shop. Tools is also ticked for products at Bunnings, and Auto parts for products at Supercheap Auto. The store picker says why a section starts unticked.
  - It runs in the background (about 10 minutes for a handful of stores, about half an hour for the 23 ticked by default, about 45 minutes for all 31; the store picker shows an estimate for what's ticked, and the progress page the time left), through the same per-store queue and gaps as the checks (a store needing several page loads waits a minute between them), and sends an alert when done: "At 3 other stores, cheapest $149 at Officeworks".
  - It only suggests. Nothing is tracked until you tick results and press **Track**.
  - **Automatic re-search:** every 30 days (`FIND_EVERY_DAYS`, 0 = off) each product is searched again at the stores it isn't at, with the stores you ticked last time. One product a night, between 01:00 and 05:00 (`TIMEZONE`), whichever has waited longest since its last search (or since it was added, if it's never been searched), through the same queue and gaps. It alerts only when it turns up a listing no earlier search found ("Found at 2 more stores"); otherwise it just leaves its results page. Products whose listings are all paused are skipped. Turn it off for one product under **Edit product** on the dashboard (or the product's details in the popup): **Search other stores again automatically**, which also says when it's next due.
- **History chart:**
  - Stepped lines, one per store, with gaps while a store is out of stock.
  - Hover to see every store's price that day, cheapest first.
  - Legend toggles, 30/60/120-day/all ranges and a table view.
  - Colourblind-safe colours with dash patterns, in light and dark mode.
- **Price patterns:**
  - Per store: low, typical and high price over the last 30 days, 90 days, year and since tracking began. "Typical" is the price it sat at for most of the period, weighted by time. Out-of-stock periods don't count.
  - How long it has been at today's price, and when it was last this low.
  - Drop and target alerts say "Lowest in 90 days" or "Lowest since tracking began (12 days)". A period is only claimed once that much has been tracked, so a new listing never says "lowest in a year".
  - Shown on the history page and in each listing's details in the popup. `GET /api/items/:id/stats` returns them.
  - **Sale seasons**, from each listing's own past years only: "Usually cheaper in late November (Black Friday): dropped then in 2025 and 2026, by about 18%". A sale here is a stretch at least 5% under the typical price of the 90 days before it. A season needs sales in the same or a neighbouring half-month in two different years, or a full year tracked with one low at least 10% under typical ("Cheapest last year in early June (EOFY sales)"). A listing on sale more than a quarter of the time has no season. Seasons are named after a sale when most of their drops fall in it: EOFY (June), Amazon Prime Day (July: the announced dates for 2024–2026, estimated after that), Black Friday week (to Cyber Monday) and Boxing Day (to 3 January). Click Frenzy isn't in the calendar: its operator went into liquidation in March 2026. Shown under the stats in the popup, the dashboard and the history page, and in the weekly summary's **Sales coming up** when one starts within 3 weeks. Until a listing has the history for it, nothing is claimed, so most listings say nothing for a year or more.
- **Amazon seller and stock:** Amazon AU listings show who sells them ("Sold by Prismtek", "Sold by LISEN Space · ships from Amazon", or Amazon AU itself) and Amazon's own availability line ("Only 4 left in stock", "Temporarily out of stock", "Currently unavailable"). A page with no featured offer ("See all buying options", often when sellers' prices are higher than usual) has no price to buy at: it reads as **No featured offer**, counts as out of stock, and alerts "Buyable again" when an offer returns. Myer Marketplace items show their partner as the seller.
- **Price drop after you buy:** **I bought this** on a listing (popup or dashboard) records the price you paid (the current price unless you type another) and the day. pricewatch works out what that store offers after you buy, from its own pages: change-of-mind returns (30 days at most stores, 28 at Anaconda and Spotlight, 60 at Target, Kathmandu and Macpac, 365 at IKEA, 7 at Chemist Warehouse, Christmas extensions where the store announces them, none at Centre Com, Mwave and Sydney Tools, and exchange only at Camera House and Ted's Cameras) and The Good Guys' 30-day price guarantee for Gold Service Extras buyers. When the price drops below what you paid while it's in stock, you get one high-priority alert: "Down $39 since you bought it… Officeworks takes change-of-mind returns for 30 days (until 2 Jan): in store only; unused…". Again only at a new low. Default priority where a return wouldn't get the money back (Scorptec refunds the lesser of the two prices); no purchase alert where the store takes no change-of-mind returns. With no time limit stated (Bunnings) it watches for 90 days; where the policy wasn't found, or a marketplace seller's own policy applies, 30 days. The listing shows "Bought for $418 on 3 Dec · returns until 2 Jan"; the weekly summary has **Since you bought**; after the window, **Pause checks** is one tap. Every store's terms, dated and linked, are on the dashboard's policies page under **After you buy**.
- **Wrong-product warnings:** a listing whose barcode or model number disagrees with the rest of its product (a different barcode, or another model of the family: "WH-1000XM5 here, WH-1000XM6 on the others") is marked **Different item?** in the popup and dashboard, with **Separate** (it becomes its own product) and **It's the same product** (asked again only if its barcode or model number changes). Until you choose, it doesn't count for Cheapest, "from $X", price-match hints or Compare. Unrelated-looking model numbers aren't enough (stores mix maker models and part numbers for one product). The add form and find results warn before such a listing joins a product, and the weekly summary lists them under **Check these**.
- **Price-match hints:** "JB Hi-Fi has it for $399: Officeworks beats that by 5%, about $379.05", on the product, the store's listing and in drop and target alerts, when a store you track the product at has a price-match or price-beat policy and another store is cheaper. Hints, not promises: see [Price-match hints](#price-match-hints).

- **Weekly summary:** Sunday at 18:00 (`SUMMARY_DAY`, `SUMMARY_TIME`, `TIMEZONE`; `SUMMARY=off` turns it off), one normal-priority alert with the week's price drops, listings at a low ("lowest in 90 days", or since tracking began once tracked for two weeks), back in stock, new finds at other stores, listings the server can't check, and a health line (pricewatch unwell, a failed backup, or "All well: 312 checks this week, last backup Sun 3:30 am"). Five lines a section at most. Nothing to say: no alert. Tapping it opens the dashboard's **Week** tab (`#/summary`, `GET /api/summary?days=7`), which shows the same summary any time, for 7, 14 or 30 days, with links to each listing.

- **Your location** (dashboard → Settings, in the footer): postcode and suburb, for delivery costs and choosing your nearest stores in later versions. It stays in your server's database (and its backups): it isn't logged, isn't sent to any store, and alerts never mention it.
- **Home stores** (Settings): your store at Officeworks, Repco, Supercheap Auto, BCF and Rebel. Their listings then show stock there ("At <store>: in stock · Order today to collect in-store tomorrow") next to the online stock. pricewatch loads those stores' pages with the same store cookie their own "choose a store" sets (store postcodes, never yours); the choice stays on your server and alerts never name the store. Store lists come from each chain's public store finder (`tools/store-lists.mjs`). Not offered: IKEA (its site always picks the store nearest the server), Bunnings (its store stock refuses the server).
- **Delivery:** each listing shows the store's standard delivery for that item on its own ("+$9.95 delivery (free on orders of $99 or more) · free click & collect", "Delivery worked out at checkout"), from a dated table of each store's own delivery page (Price-match & returns policies → Delivery). When delivery changes which store is cheapest, or what it costs, the product says "With delivery: $101 at David Jones". Price-match hints add the competitor's delivery where the policy compares "their price including delivery", and say so when it isn't known. Nothing is guessed: fees a store only shows at checkout or for a postcode aren't shown, and pricewatch never opens a cart or sends your postcode. Member offers (OnePass, Pulse, ClubTED…) are listed but not applied yet. The Cheapest badge, alerts and history still use the item price.
- **Member prices** (Settings → Member programs): tick the programs you're in (Kathmandu, Macpac, Anaconda, rebel Active, Club BCF, Supercheap, Spotlight VIP, Petbarn, Priceline Pulse, Repco Rewards; OnePass, ClubTED, David Jones card for delivery). Where a store shows a member price beside the regular one, it's your price there: drops, targets, the cheapest store, history and the weekly summary use it, marked "member price", and the listing says "Member price · $199.98 regular". Ticking or unticking recalculates the listing and its history (no alert for it). Price-match hints use the price everyone pays, and are left out where your member price already beats them. Member delivery offers apply (Pulse: free over $60). Your programs stay on your server.
- **Sale-week checking** (Settings → Sale-week checking): during Boxing Day (23 Dec to 4 Jan; Myer to 10 Jan), Black Friday (from 12 days before to 2 days after Cyber Monday), EOFY (31 May to 30 June) and Prime Day (Amazon only), listings at the stores having the sale are checked every 2 hours instead of 6 (1 to 4 hours, or off). The windows come from the stores' own published dates (docs/PLAN.md, phase 31). The dashboard says "Boxing Day sales: checking every 2 h until 4 Jan" (and, three weeks ahead, when it starts). Drop and target alerts during a sale name it and say when the price isn't its lowest ("Boxing Day sales: not its lowest, $189 on 3 Nov"). One "Boxing Day sales have started" alert at 18:00, once something you track is down since before the sale; nothing if nothing is. `SALES=off` turns the calendar off.
- **After-sale reports** (Week → Past sales): at 6 pm the day after a sale ends (Boxing Day: 5 Jan), how each listing did: its last price before the sale, its lowest during it and when, and its price now, under **new low**, **back to an earlier low**, **dropped**, **went up**, **no change** or **added during the sale** (stores still on, like Myer to 10 Jan, are marked). Your price, member prices included. Kept as built, to compare with the next one. One alert if anything dropped ("Boxing Day sales 2026: how it went"), with the best three.
- **Unit prices:** at stores whose titles say what's in the pack (Chemist Warehouse, Priceline, Petbarn; oils and fluids at Repco, Supercheap and Autobarn), a listing shows its size and price per kg, litre, 100 g / 100 mL or each ("13 kg · $9.23/kg"), and so do find results. A product with listings in different sizes says which is cheapest by the unit. Sizes come from the title, including multipacks ("12 x 405g"); appliance capacities (an 8 kg washer, a 1.7 L kettle), lengths, data sizes and a pet's weight range are not sizes.
- **Titles:** a listing keeps a title you typed or changed. A title left as the page gave it is updated when a check reads a better one (a fixed reader, for example).

- **Nightly backups** of the database into `./backups`, the newest 14 kept (see [Backups](#backups)).
- **Phone app:** the dashboard installs to your home screen from the Tailscale address (see [Web dashboard](#5-web-dashboard)).
- **Web dashboard:** everything the popup does, in any browser on your LAN or tailnet, phone included (see [Web dashboard](#5-web-dashboard)). It can also add a product from a pasted link.

## Setup

You need a Linux server with Docker and the Compose plugin. Your phone and the computer running Brave must be able to reach it over the LAN, Tailscale, or both.

### 1. Server

```sh
git clone https://github.com/fipity/pricewatch.git && cd pricewatch
cp .env.example .env
mkdir -p backups && chmod 2775 backups   # nightly backups land here (see "Backups")
openssl rand -hex 24          # paste into .env as API_KEY
openssl rand -hex 4           # pick a topic, e.g. NTFY_TOPIC=pricewatch-<that>
nano .env                     # set BIND_ADDR (see "Network access" below)
docker compose up -d --build
./scripts/api.sh GET /api/status
```

This starts two containers:
- `pricewatch`: the API and checker. It listens on `PRICEWATCH_PORT`, default 8096, and keeps its SQLite database in the `pricewatch-data` volume.
- `ntfy`: listens on `NTFY_PORT`, default 8097, and keeps a 72-hour message cache in `ntfy-cache`.

Chromium only runs during a check and closes after a minute idle. Idle, the server uses about 130 MB.

### 2. Network access

Ports bind to **one address**, `BIND_ADDR`. Docker-published ports bypass UFW/iptables rules, so this binding is what keeps pricewatch off the internet. **Never set `0.0.0.0` on a machine with a public IP.**

| You want | `BIND_ADDR` | Then |
|---|---|---|
| This machine only | `127.0.0.1` (default) | |
| LAN | the server's LAN IP, e.g. `192.168.1.20` | Give the server a **DHCP reservation** so the IP never changes. If the address is missing, Docker can't start the containers. |
| Tailscale | either of the above | Run the two `tailscale serve` commands below. |
| LAN + Tailscale | the LAN IP | Point `tailscale serve` at the LAN IP. |

**Tailscale.** `tailscale serve` gives each service an HTTPS address on your tailnet, with a real certificate, that only your tailnet devices can reach. Run these once, as root, on the server, using the same address as `BIND_ADDR`:

```sh
sudo tailscale serve --bg --https=443  http://<BIND_ADDR>:8096   # pricewatch
sudo tailscale serve --bg --https=8443 http://<BIND_ADDR>:8097   # ntfy
tailscale serve status
```

That gives you `https://<host>.<tailnet>.ts.net` for the extension and `https://<host>.<tailnet>.ts.net:8443` for ntfy:
- The settings survive reboots.
- If you later change `BIND_ADDR`, run them again.
- Remove them with `sudo tailscale serve reset`.
- HTTPS certificates need to be enabled for the tailnet: admin console → DNS → *Enable HTTPS*.
- Set `NTFY_BASE_URL` in `.env` to the ntfy address, so links in the ntfy web app are right.
- Set `PUBLIC_URL` in `.env` to the pricewatch address (`https://<host>.<tailnet>.ts.net`), so tapping a "found at other stores" alert opens the results. Without it the alert still arrives, with no link.

Use the Tailscale addresses on your laptop and phone; they work at home and away. LAN addresses (`http://<LAN IP>:8096`) only work at home.

### 3. Phone alerts (ntfy for Android)

1. Install **ntfy** from F-Droid or Google Play.
2. Settings → *Default server* (or "Use another server" when subscribing): enter your ntfy address, `https://<host>.<tailnet>.ts.net:8443` or `http://<LAN IP>:8097`. The phone must be on Tailscale, or at home, to receive alerts.
3. Tap **+** and subscribe to the exact value of `NTFY_TOPIC` from `.env`. Type the value itself (e.g. `pricewatch-1a2b3c4d`), not the words `NTFY_TOPIC`.
4. Self-hosted servers use *instant delivery*: the app keeps a connection open. Allow ntfy to ignore battery optimisation (the app offers this) so Android doesn't kill it.
5. Test: `./scripts/api.sh POST /api/alerts/test`, or **Send a test alert** in the extension's options.

Auth is off, so anyone who can reach ntfy and knows the topic can read or post to it. Keep it on your LAN/tailnet and use an unguessable topic.

### 4. Extension (Brave or any Chromium browser)

The extension isn't in a web store. You load it unpacked:

1. Get a build, by either:
   - **Automatic updates (Linux, recommended):** on the computer running Brave, run once:
     ```sh
     curl -fsS https://<host>.<tailnet>.ts.net/extension/install.sh | sh
     ```
     (or download `install.sh` from that address, read it, then `sh install.sh`). It needs no root. It installs `~/.local/bin/pricewatch-extension-update` and a systemd user timer that checks the server every 15 minutes, downloads a new build into `~/pricewatch-extension` (checking its sha256), and swaps it in. The extension notices the new files within 15 minutes and reloads itself, keeping its settings. See [Extension updates](#extension-updates).
   - **Building it on the server:** `./scripts/build-extension.sh` writes `extension/dist/`. Copy that folder to the computer running Brave, e.g. `rsync -a --delete <user>@<server>:pricewatch/extension/dist/ ~/pricewatch-extension/`.
   - **Downloading a release:** `pricewatch-extension-vX.Y.Z.zip` from the [releases page](https://github.com/fipity/pricewatch/releases), unzipped into a folder. Tagging `v*` builds it automatically.
2. Open `brave://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick the folder. Pin the pricewatch icon.
3. Right-click the icon → **Options**. Enter the server address (the Tailscale `https://…ts.net` address, or `http://<LAN IP>:8096`) and the `API_KEY`. Click **Save**, allow access to that one address, and check you see *Connected*.

To update: replace the folder's contents and click ↻ on the extension card. The extension ID is fixed (`ploodebgkbdjiallbcdflmimehohfbdj`), so your settings stay.

**Permissions.** `activeTab` and `scripting` read the current page, only when you click *Track this page*. `storage` keeps the server address and key in this browser profile. Host access covers only the server address you enter.

### 5. Web dashboard

Open the server's address in any browser: the Tailscale `https://…ts.net` address (best on a phone), or `http://<LAN IP>:8096`. Enter the `API_KEY` once. It's kept in that browser's local storage, and **Sign out** removes it.

- **Products:** each product with its stores, cheapest first, the price, was price, stock, target, a sparkline and the "Lowest in 90 days" note. Search by name or store. Tap a store to change its alerts and target, see its price pattern, check it now, open its history chart, pause it or delete it. **Edit product** renames a product or merges another one into it. A store's **Same product as… / Move** puts it with another product, and **Separate** makes it its own product again. Stores of one product share one history graph.
- **Find at other stores** (on each product): pick stores, then watch the results come in. Leave and come back any time: the product card shows "Searching other stores…" and then "Found at other stores (3)". Tick the listings that really are this product and press **Track**; they join the product with the usual alert settings. The extension popup's **Find at other stores** button opens this page (sign in to the dashboard once in that browser).
- **Compare:** tick any products (up to 8 store lines) and see them on one chart, even if they aren't the same item. Switch the chart to **% change** when prices are far apart: each line then starts at 0% at its first price in the range.
- **Add:** paste a product link. The server loads the page in its own browser and shows what it found (price, stock, store, and a matching product you already track). You confirm, as in the extension. Stores that block the server (see [Stores](#stores)) can't be added this way or any other.
- **Alerts:** the last 100 alerts, and a test button.

**Install it as an app on your phone.** The dashboard is a home-screen app: it opens full screen with its own icon, like an app, without the browser's address bar.
- **Android (Chrome or Brave):** open the Tailscale address (`https://<host>.<tailnet>.ts.net`), sign in, then menu ⋮ → **Install app** (or **Add to Home screen**). Signing in carries over, since the app shares the browser's storage.
- **iPhone (Safari):** Share → **Add to Home Screen**. iOS gives home-screen apps their own storage, so sign in once more inside the app.
- **It needs the `https://` Tailscale address.** Browsers only install apps from secure addresses, so the LAN address (`http://<LAN IP>:8096`) can only make a plain bookmark-style shortcut.
- **No offline mode:** with no connection to the server it shows "Couldn't reach pricewatch" and a **Try again** button.
- Product pages open in your browser; history pages stay in the app.
- The icons are made from `web/public/icon.svg` by `./dev.sh node tools/icons.mjs`. Rerun it if you change the SVG.

The pages are served by the pricewatch server itself, with a strict Content-Security-Policy (scripts and styles from the server only). The data still needs the API key, exactly like the extension. Don't expose port 8096 to the internet; keep it on the LAN and tailnet.

## Day to day

```sh
docker compose logs -f pricewatch        # what the checker is doing
./scripts/api.sh GET /api/items          # everything tracked
./scripts/api.sh GET /api/items/3/checks # one item's check log
./scripts/api.sh GET /api/alerts         # alerts sent
./scripts/backup.sh                      # manual DB copy → backups/ (nightly ones are automatic)
./scripts/restore.sh backups/<file>.db   # put a backup back (see "Backups")
git pull && docker compose up -d --build # update the server
```

### Prices from your browsing

When a tab finishes loading the page of a listing you track, the extension reads it with the same extractor the server uses and sends what it saw (`POST /api/items/:id/observe`). It counts like a server check for the price history, charts, stats and alerts:
- **Alerts.** A drop you were the first to see is alerted ("Seen while you were on the page"), and the next server check at that price stays quiet.
- **Different prices.** Your browser can see a different price from the server, such as a member price when you're logged in or a local store's stock. So a reading while browsing never repeats an alert the listing had in the last week (a drop to the same price or higher, back in stock, the same target). Those readings still go into the history, which then shows both prices taking turns.
- **Limits.** At most one reading per listing every 10 minutes. A reading made while browsing isn't a server check: it doesn't reset a failing listing, and the watchdog doesn't count it.

**Permission, per store.** Brave only lets the extension see and read pages of stores you allowed. Allow them in **Options → Prices from your browsing → Let pricewatch read prices on the stores you track**, or from the popup ("Allow reading <store> pages") when you track a page. Nothing else is read, and **Stop** takes a store away again. Opening the popup on a tracked page also reads it, with no store permission needed (the toolbar click allows that one tab). Options shows the last few readings, and has a switch to turn all of it off.

**Browse-only listings.** Harvey Norman, Kogan, Dick Smith, eBay, Catch, Big W, Bing Lee and Kmart block the server. Track their pages from the extension and they're added **browse-only**:
- The server never checks them, so there are no failed checks or "broken" alerts.
- Their price changes when you visit, and the listing shows "Updated when you visit · last seen 3 days ago".
- What you saw when you added it is the starting price.

Any listing can be switched to browse-only, or back, in its settings: **Only update when I visit (no server checks)**. Their pages are read by the generic reader (JSON-LD, microdata, meta tags), which hasn't been tried on these stores from the server, because they block it. If one reads wrong, the popup says so when you track it.

### Price-match hints

Some stores match or beat a competitor's lower price. When you track a product at one of them and another store you track it at is cheaper, pricewatch says so: on the product card ("JB Hi-Fi has it for $399: Officeworks beats that by 5%, about $379.05"), in the store's listing (with how to claim it, the conditions and a link to the store's policy page), on the cheaper listing ("Officeworks beats this by 5%: show them $399 at JB Hi-Fi"), and as one extra line in drop and target alerts. A hint never sends an alert by itself. The dashboard's **Price-match policies** page (footer link, `#/price-match`; `GET /api/price-match`) lists every store's policy.

| Store | Policy (read 5 Dec 2026 from the store's own page) |
|---|---|
| Officeworks | Beats by 5%. In store or 1300 633 423, not online. Australian retailers and AU websites with local stock; not marketplace sellers it can't verify, or prices not open to the public. |
| Bunnings | Beats by 10% (with GST and delivery). In store, or online chat. Not for Bunnings Marketplace items. |
| Anaconda | Beats by 10%. In store, before buying. The competitor needs an Australian retail store; not marketplaces, warehouses or clearance. |
| Supercheap Auto | Says it beats; the page doesn't say by how much, so hints say "under $X". |
| BCF, Rebel | Match. Australian businesses with an ABN; not marketplace sellers. |
| Myer | *May* match, in person at a store, before buying. The competitor needs an Australian store; not online-only shops, memberships or warehouses. |
| Appliances Online | Matches Australian retailers' prices advertised in the last 14 days, by phone or chat. Not agency brands (Miele, ASKO, Liebherr, Weber and others). |
| Umart, MSY | Match select Australian retailers; not Amazon, eBay or other marketplaces (MSY's page is Umart's: the same group). |
| Spotlight | Beats by 10%, in store only (not online). The competitor needs an Australian store; not warehouses, auctions or clearance. |
| Petbarn | Matches Australian competitors on a .com.au domain (the display price, without delivery), before buying. Not subscription prices or marketplaces. |
| Macpac | Matches Australian competitors with an ABN (with delivery): in store, or by phone for online orders. Not marketplace sellers. |
| Autobarn | Matches identical products in stock (with delivery); online orders get a gift card for the difference, claimed the day you buy. Not member prices, marketplaces, local or regional retailers. |
| Sydney Tools | Matches Australian authorised dealers with a physical store, before buying. Not online-only shops, marketplaces, Festool or Fein. |
| David Jones | Matches Australian retailers with a physical store, before buying (in store or live chat). Not online-only shops, marketplace sellers, warehouses or member discounts. |
| Camera House, Ted's Cameras | *May* match: Camera House stores review each request; Ted's replies to an online price enquiry with its best price (items over $100). |
| JB Hi-Fi | *May* match: every product page says "Seen it cheaper? Ask for a JB Deal!" (live chat, 13 52 44 or in store). It has no written policy, so there are no known conditions (read 6 Dec 2026). |

Policies for the stores added in phase 25 were read on 6 Dec 2026.

No hints from: Scorptec (no official policy), The Good Guys (no match policy; its 30-day guarantee is store credit with Gold Service Extras), Big W (its Black Friday 2026 promise was a one-off), PLE, Centre Com, Mwave, Target, Costco, Amazon AU, Kmart, Chemist Warehouse, Priceline, Kathmandu, Repco and IKEA (no policy on their pages), and Harvey Norman and Bing Lee (their policy pages couldn't be read from the server). Every store can still be the cheaper store a hint names.

A hint needs:
- the cheaper listing **in stock** (unknown isn't enough), with a price read in the last 3 days (a visit counts, for browse-only stores);
- your listing at the matching store priced and not out of stock;
- **the same model**: a different barcode or model number, or titles naming two models of one family (WH-1000XM5 vs WH-1000XM6), means no hint. With nothing to compare, the hint says "check it's the same model";
- the store's own rules: physical store, marketplace, membership, named exclusions and brands. Amazon AU listings say who sells them (read from the buy box), so a marketplace seller is left out where a policy excludes them and named where it doesn't; Myer Marketplace items are recognised from their "Marketplace partner" line. Where pricewatch can't tell, the hint says what to check.

**Hints, not promises.** Policies change and each store decides on the day. pricewatch can't see clearance, bundles, delivery costs or who the marketplace seller is. The policies live in `server/src/pricematch.ts` with the page and the date they were read; after 6 months, hints say the reading is old. To update one, read the store's page again and change its entry and date.

### Extension updates

The server image builds the extension and offers it at `/extension/build.json` (version, build id, sha256) and `/extension/pricewatch-extension.tar.gz`. These are open without the API key: it's this repository's code, nothing secret. The installer above sets up the laptop side. After that, updating the server (`git pull && docker compose up -d --build`) updates the extension too:
- Within 15 minutes, the laptop's timer downloads the new build into the folder Brave loads.
- Within 15 more, the extension sees the new files and reloads.
- **Options → Updates → Check for an update now** does the second step at once.
- Keep **Developer mode** on in `brave://extensions`. Load unpacked needs it anyway, and with it off Brave would switch a reloaded unpacked extension off.
- If the extension is more than an hour behind the server, the popup says so and shows the install command, so a stopped updater gets noticed.
- `systemctl --user list-timers pricewatch-extension-update.timer` shows when it last ran, and `pricewatch-extension-update` runs it by hand.

### Backups

The server backs up its database every night at 03:30 (`BACKUP_TIME`, in `TIMEZONE` unless `BACKUP_TIMEZONE` is set) into `./backups` as `pricewatch-auto-<date>-<time>.db`, and keeps the newest 14 (`BACKUP_KEEP`; 0 turns it off). If the server was off at 03:30, it backs up when it next runs that day. Each copy is made with SQLite's online backup (safe while checks are running), checked, and is a single self-contained file. A failed backup sends a high-priority alert saying why. The dashboard's **Alerts** tab shows the last backup and the next one, and has **Back up now**.

The server runs as user 1001 in its container. To write to `./backups` it joins your group (`BACKUP_GID` in `.env`, from `id -g`), so the folder must be group-writable. `chmod 2775 backups` does that; the setgid bit gives the backups your group, so you can read and delete them. The copies are readable by you and your group only (mode 640).

`./scripts/backup.sh` still makes a manual copy (`pricewatch-<date>-<time>.db`). Manual copies are never deleted by the rotation.

**Restore a backup:**

```sh
./scripts/restore.sh backups/pricewatch-auto-20261205-033000.db
```

It stops pricewatch, checks the backup, keeps the current database as `pricewatch.db.before-restore` in the volume, copies the backup in, and starts pricewatch again. (Don't use `docker compose cp` for this: the file would belong to root, which the server can't open, and the old database's `-wal` file would be left beside it.)

### When pricewatch itself is in trouble

A watchdog inside the server looks every 15 minutes for problems with pricewatch itself, not just one store:
- no check has worked for 12 hours while listings are waiting,
- the server's browser (Chromium) won't start,
- 80 % or more of the last 6 hours' checks failed, at 3 or more stores.

You get one high-priority "pricewatch is unwell" alert, and the dashboard shows a red banner with the reason. While it's unwell, the per-listing "check failing" alerts are held, so you get one alert about the cause instead of one per listing. When checks work again at a few stores, you get "pricewatch is working again". A listing that is still failing after that sends its own alert at its next failed check.

If the container itself is down, nothing inside it can alert you. Docker restarts it (`restart: unless-stopped`) and checks its health every minute. There is no outside uptime check, on purpose.

Settings live in `.env`; see [`.env.example`](.env.example) for every option. After changing it, run `docker compose up -d`.

**Troubleshooting:**
- **The extension says "Server unreachable":**
  1. Open the address in a browser tab; `/api/health` should answer.
  2. Check that the device is on the LAN or Tailscale.
  3. Check that `BIND_ADDR` is the server's current IP.
- **No phone alerts:**
  1. Send a test alert.
  2. Check that the app's subscribed topic is exactly `NTFY_TOPIC`.
  3. Check that the phone can open the ntfy address in its browser.
- **A listing keeps failing.** The popup shows the reason, and the server sends one "broken" alert after 3 failures in a row. Stores change their pages; see the next section.

## Stores

| Kind | Stores with their own extractor |
|---|---|
| General | Amazon AU, JB Hi-Fi, The Good Guys, Officeworks, Bunnings |
| PC and tech | Scorptec, Centre Com, Mwave, PLE, Umart |
| Home and department | Appliances Online, Myer, Target, Costco |
| Outdoor, auto and sport | BCF, Anaconda, Rebel, Supercheap Auto, Kathmandu, Macpac, Repco, Autobarn |
| Department, home and craft | David Jones, IKEA, Spotlight |
| Health, beauty and pets | Chemist Warehouse, Priceline, Petbarn |
| Tools | Sydney Tools |
| PC and cameras | MSY, Camera House, Ted's Cameras |

A store's own extractor gives its proper name, the "was" price or RRP where the page shows one, and rejects category, listing and bundle pages that the generic heuristics would otherwise read as a product. The price tracked is the one everyone pays: member and club prices (Rebel, Anaconda, Spotlight's VIP, Kathmandu, Macpac, Petbarn's Friends for Life, Repco Rewards) are ignored. Some stores need a word:
- **Repco:** stock depends on the store you'd pick, and the server picks none, so Repco listings show stock as unknown (its pages say "in stock" and its search says "out of stock" for everything). Prices are its default ones; the store you choose may differ.
- **Petbarn:** each size is its own listing (/p/<name>/<size code>), with its own price and barcode.
- **Kathmandu:** each colour has its own page; the colour is in stock if any size can be bought online. A link with `?variant=` is one size.
- **Spotlight:** each colour is its own listing.
- **Camera House:** brand cashback (BONUS $400 Cashback) is claimed from the brand, so it never lowers the tracked price.
- **Ted's Cameras:** its pages give its own item number where a model number would be, so model numbers come from elsewhere (search and other stores).
- **Repco and Autobarn:** one product sits under several category paths; listings are stored as the short `/p/<code>` address, so any of them is recognised. Costco prices are shown without logging in; the discounted "Your Price" is tracked, with the "Online Price" as the was-price. Myer pages with sizes report the default size's price.

**Search.** Every store above except Mwave has a search reader, used to find a product you track at other stores. It reads the store's normal search results page in the server's browser: product name, price, and the model number where the page shows it. Sponsored results are skipped, and only links to the store's own product pages are kept (no categories, brands or services). Mwave's results page draws nothing for the server, so Mwave isn't searched. Barcode searches are only used where one was checked to work: JB Hi-Fi, Officeworks and Umart (checked 2026-12-04), and Kathmandu, Petbarn, Spotlight and Ted's Cameras (checked 2026-12-06). Try a store's search from the command line:

```sh
./dev.sh search jbhifi "Google TV Streamer 4K"
```

**Not added.** Coles, Dan Murphy's, Mitre 10, Total Tools, Temple & Webster and EB Games block the server's ordinary browser (probed in phase 24, 2026-12-06). They aren't supported at all, not even browse-only.

**Browse-only.** These stores refuse the server's ordinary headless Chrome, and pricewatch doesn't work around bot protection (see [Be polite](#be-polite)): Harvey Norman, Kogan, Dick Smith, eBay AU, Catch, Big W, Bing Lee and Kmart (checked 2026-12-03). The server never loads them. You can still track them from the extension, and their prices update when you visit the page (see [Prices from your browsing](#prices-from-your-browsing)).

## Adding a store

Most shops already work through the generic extractors: JSON-LD, microdata, OpenGraph tags and heuristics. Add a site-specific extractor only when a store gets something wrong.

1. See what the generic chain reads from a live page:
   ```sh
   ./dev.sh extract 'https://www.example.com.au/p/some-product'
   ```
2. Save a trimmed copy of the page as a test fixture. The optional selector keeps a part of the page that trimming would otherwise drop.
   ```sh
   ./dev.sh capture example-instock 'https://www.example.com.au/p/some-product' ['#product-main']
   ```
   Fixtures pass through `tools/scrub.mjs`, which removes delivery locations, the "your store" the site picked from your IP, session IDs and greetings. **Search the file for your suburb, postcode and nearby store names** before committing; a new store may show your location in a way the scrubber doesn't know yet.
3. Write `shared/src/sites/example.ts`, modelled on the existing ones:
   ```ts
   export const example: Extractor = {
     id: 'example',
     store: 'Example',
     matches: (url) => hostIs(url, 'example.com.au'),
     extract(doc, url) {
       if (!url.pathname.startsWith('/p/')) return null;           // unsure: let the generic chain decide
       if (url.pathname.startsWith('/p/all')) return { isProduct: false }; // a listing: definitely not a product
       const price = parsePriceCents(text(doc, '[data-price]'));
       return { isProduct: true, priceCents: price, stock: stockFromText(text(doc, '.add-to-cart')) };
     },
   };
   ```
   Return only what the generic chain gets wrong; everything else is merged in from JSON-LD and the other sources. Use only layout-free DOM APIs (`textContent`, `querySelector`, attributes). The same code runs in the extension, in the server's Chromium, and in the tests, and `npm run lint` rejects `innerText` and friends.
4. List it in `shared/src/registry.ts`, add a case to `shared/test/sites.test.ts`, and run `./dev.sh npm test`.
5. Optional, so the store can be searched: add `isProductUrl(url)` (the shape of its product URLs) and a `search`, usually `cardSearch({ url, cards, title, price })` from `sites/_search.ts`. Check it live and save a fixture with `./dev.sh search example "some product" --save example`, scan the fixture for locations as in step 2, and add a case to `shared/test/search.test.ts`.

## Development

The host only needs Docker. `./dev.sh` runs Node tooling inside the Playwright image (Node 24 and Chromium).

```sh
./dev.sh npm ci          # install
./dev.sh npm test        # lint, build and every test: extractors, server, extension and dashboard e2e in Chromium
./dev.sh npm run typecheck
```

Layout:
- `shared/`: extractors, bundled as `extractor.js` for both sides.
- `server/`: Fastify, `node:sqlite`, the scheduler and alerts.
- `extension/`: MV3, Vite and Chart.js. `extension/src/lib` is the UI library shared with the dashboard.
- `web/`: the web dashboard (Vite). It reuses the extension's UI library and history page, and is served by the server from `web/dist`.
- `docs/PLAN.md`: decisions.
- `docs/PROGRESS.md`: what was built, phase by phase.

## Be polite

pricewatch is for **personal use**. It identifies as an ordinary desktop Chrome and checks each item a few times a day, with at least a minute between requests to the same store. It doesn't use stealth plugins, solve captchas or get around bot protection. If a store blocks it, that listing is marked broken rather than retried harder. Keep the item count and interval reasonable, and respect each store's terms.

## Licence

[MIT](LICENSE)
