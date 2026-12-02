# pricewatch

Self-hosted price tracker for Australian stores: a Brave/Chromium extension to add
and view items, and a Docker Compose backend that checks prices around the clock
and sends alerts to your phone through a self-hosted [ntfy](https://ntfy.sh).

> **Status: in development.** Phases 1–5 of 6 (extractors, server, alerts, extension, product groups) are done. See
> [docs/PLAN.md](docs/PLAN.md) and [docs/PROGRESS.md](docs/PROGRESS.md). Setup
> instructions arrive with the server and extension.

## Supported stores

Amazon AU, JB Hi-Fi, The Good Guys, Officeworks and Bunnings have site-specific
extractors. Any other shop works through the generic chain: schema.org JSON-LD,
microdata, OpenGraph product tags, then heuristics.

## Development

The host needs only Docker. `./dev.sh` runs Node tooling in the Playwright image:

```sh
./dev.sh npm ci          # install
./dev.sh npm test        # lint + build + all tests
./dev.sh extract <url>   # what the extractors read from a live page
```

## Server (early)

```sh
cp .env.example .env            # then set API_KEY (openssl rand -hex 24)
docker compose up -d --build
./scripts/api.sh GET /api/status
./scripts/api.sh POST /api/items '{"url":"https://www.jbhifi.com.au/products/…","title":"…"}'
./scripts/api.sh GET /api/items
./scripts/api.sh POST /api/alerts/test   # sends a test notification to NTFY_TOPIC
```

ntfy runs alongside on port 8097 (127.0.0.1 by default). Phone setup comes in
phase 6.

The port binds to `127.0.0.1` by default. Full setup, Tailscale and LAN notes
come in phase 6.

## Extension (early)

```sh
./scripts/build-extension.sh     # → extension/dist
```

In Brave: `brave://extensions` → Developer mode → Load unpacked → pick the
`dist` folder (copy it to the machine running Brave first). Then open the
extension's Options and enter the server address and API key.

## Licence

MIT. For personal use: pricewatch checks each item a few times a day, spaced out
per store, with a normal browser profile.
