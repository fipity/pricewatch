# pricewatch

Self-hosted price tracker for Australian stores: a Brave/Chromium extension to add
and view items, and a Docker Compose backend that checks prices around the clock
and sends alerts to your phone through a self-hosted [ntfy](https://ntfy.sh).

> **Status: in development.** Phase 1 of 6 (price extractors) is done. See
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

## Licence

MIT. For personal use: pricewatch checks each item a few times a day, spaced out
per store, with a normal browser profile.
