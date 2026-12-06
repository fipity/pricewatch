import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = DatabaseSync;

/** Schema changes, applied in order once each. Never edit a shipped migration; add a new one. */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE groups (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    gtin        TEXT,
    mpn         TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );

  CREATE TABLE items (
    id                    INTEGER PRIMARY KEY,
    group_id              INTEGER NOT NULL REFERENCES groups(id),
    url                   TEXT NOT NULL UNIQUE,
    store                 TEXT NOT NULL,
    domain                TEXT NOT NULL,
    title                 TEXT NOT NULL,
    image_url             TEXT,
    currency              TEXT NOT NULL DEFAULT 'AUD',
    gtin                  TEXT,
    mpn                   TEXT,
    sku                   TEXT,
    brand                 TEXT,
    -- alert settings
    alert_any_drop        INTEGER NOT NULL DEFAULT 1,
    drop_threshold_pct    REAL,              -- NULL = server default
    alert_back_in_stock   INTEGER NOT NULL DEFAULT 1,
    -- latest state from server checks
    price_cents           INTEGER,
    was_price_cents       INTEGER,
    stock                 TEXT NOT NULL DEFAULT 'unknown',
    last_status           TEXT,             -- ok | price_not_found | blocked | timeout | nav_error | not_product
    last_error            TEXT,
    last_checked_at       TEXT,
    last_ok_at            TEXT,
    baseline_at           TEXT,             -- first successful server check; no alerts before it
    alert_ref_cents       INTEGER,          -- price drops are measured from here (phase 3)
    -- scheduling
    next_check_at         TEXT NOT NULL,
    retry_attempt         INTEGER NOT NULL DEFAULT 0,
    fail_streak           INTEGER NOT NULL DEFAULT 0,
    broken_alerted        INTEGER NOT NULL DEFAULT 0,
    paused                INTEGER NOT NULL DEFAULT 0,
    created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX items_due ON items(next_check_at) WHERE paused = 0;
  CREATE INDEX items_group ON items(group_id);

  -- One row per change in price or stock (not per check).
  CREATE TABLE price_history (
    id               INTEGER PRIMARY KEY,
    item_id          INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    observed_at      TEXT NOT NULL,
    price_cents      INTEGER,
    was_price_cents  INTEGER,
    stock            TEXT NOT NULL,
    source           TEXT NOT NULL DEFAULT 'server'   -- server | extension (seen when added) | browse (migration 5)
  );
  CREATE INDEX price_history_item ON price_history(item_id, observed_at);

  -- Every check attempt.
  CREATE TABLE checks (
    id           INTEGER PRIMARY KEY,
    item_id      INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    started_at   TEXT NOT NULL,
    duration_ms  INTEGER NOT NULL,
    status       TEXT NOT NULL,
    http_status  INTEGER,
    price_cents  INTEGER,
    stock        TEXT,
    attempt      INTEGER NOT NULL,
    trigger      TEXT NOT NULL,   -- schedule | retry | manual | added
    extractor    TEXT,
    error        TEXT
  );
  CREATE INDEX checks_item ON checks(item_id, started_at);

  CREATE TABLE alert_log (
    id          INTEGER PRIMARY KEY,
    item_id     INTEGER REFERENCES items(id) ON DELETE SET NULL,
    kind        TEXT NOT NULL,        -- drop | big_drop | back_in_stock | broken | test (| target, migration 3)
    dedupe_key  TEXT NOT NULL UNIQUE,
    priority    TEXT NOT NULL,
    title       TEXT NOT NULL,
    message     TEXT NOT NULL,
    url         TEXT,
    sent_at     TEXT NOT NULL,
    delivered   INTEGER NOT NULL DEFAULT 0,
    error       TEXT
  );

  CREATE TABLE settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
  );
  `,
  // 2: delivery retries for alerts that ntfy didn't accept.
  `ALTER TABLE alert_log ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE alert_log ADD COLUMN priority_num INTEGER NOT NULL DEFAULT 3;
   ALTER TABLE alert_log ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';`,
  // 3: target price alerts. target_alerted = 1 once the price at or under the
  // target has been alerted; back to 0 when the price goes above it again.
  `ALTER TABLE items ADD COLUMN target_price_cents INTEGER;
   ALTER TABLE items ADD COLUMN target_alerted INTEGER NOT NULL DEFAULT 0;`,
  // 4: finding a product at other stores. A run searches the chosen stores in
  // the background; results are only suggestions until the user ticks them.
  // Runs go with their product (cascade), so deleting or merging it still works.
  `
  CREATE TABLE find_runs (
    id           INTEGER PRIMARY KEY,
    group_id     INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    status       TEXT NOT NULL DEFAULT 'queued',   -- queued | running | done | cancelled
    created_at   TEXT NOT NULL,
    started_at   TEXT,
    finished_at  TEXT
  );
  CREATE INDEX find_runs_group ON find_runs(group_id, id);

  -- One row per store searched in a run.
  CREATE TABLE find_stores (
    run_id      INTEGER NOT NULL REFERENCES find_runs(id) ON DELETE CASCADE,
    store_id    TEXT NOT NULL,                     -- extractor id
    store       TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending',   -- pending | done | not_found | failed
    query_kind  TEXT,                              -- mpn | gtin | title: the query that found something (or the last tried)
    query       TEXT,
    searches    INTEGER NOT NULL DEFAULT 0,
    opened      INTEGER NOT NULL DEFAULT 0,
    error       TEXT,
    PRIMARY KEY (run_id, store_id)
  );

  -- Listings found, with what the product page said, so tracking one needs no new load.
  CREATE TABLE find_results (
    id               INTEGER PRIMARY KEY,
    run_id           INTEGER NOT NULL REFERENCES find_runs(id) ON DELETE CASCADE,
    store_id         TEXT NOT NULL,
    store            TEXT NOT NULL,
    url              TEXT NOT NULL,
    title            TEXT NOT NULL,
    price_cents      INTEGER,
    was_price_cents  INTEGER,
    stock            TEXT NOT NULL DEFAULT 'unknown',
    currency         TEXT,
    image_url        TEXT,
    gtin             TEXT,
    mpn              TEXT,
    sku              TEXT,
    brand            TEXT,
    match            TEXT NOT NULL,                -- strong | possible
    reason           TEXT NOT NULL,                -- gtin | mpn | title
    score            REAL NOT NULL,
    flags            TEXT NOT NULL DEFAULT '[]',   -- price_far | variant | unconfirmed
    item_id          INTEGER REFERENCES items(id) ON DELETE SET NULL,  -- tracked from here, or already tracked
    UNIQUE (run_id, url)
  );
  `,
  // 5: prices from your own browsing. browse_only listings get no server checks
  // (stores that block the server); last_seen_at is the last time the extension
  // read the page while you were on it. price_history.source gains 'browse'.
  `ALTER TABLE items ADD COLUMN browse_only INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE items ADD COLUMN last_seen_at TEXT;
   DROP INDEX items_due;
   CREATE INDEX items_due ON items(next_check_at) WHERE paused = 0 AND browse_only = 0;`,
  // 6: sold by a marketplace seller rather than the store (1), by the store (0),
  // or not known (NULL). Price-match policies leave marketplace items out.
  `ALTER TABLE items ADD COLUMN marketplace INTEGER;`,
  // 7: automatic re-search. auto_find = 0: the product opted out. find_runs.auto
  // = 1: started by the nightly re-search (it alerts only on news).
  `ALTER TABLE groups ADD COLUMN auto_find INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE find_runs ADD COLUMN auto INTEGER NOT NULL DEFAULT 0;`,
  // 8: "It's the same product" for a listing flagged as maybe a different item:
  // the barcode|model number it was said for (asked again when they change).
  `ALTER TABLE items ADD COLUMN identity_ok TEXT;`,
  // 9: the buy box, where the page says (Amazon AU): who sells it, who ships it
  // (when someone else), and the page's availability line ("Only 3 left in stock").
  `ALTER TABLE items ADD COLUMN seller TEXT;
   ALTER TABLE items ADD COLUMN ships_from TEXT;
   ALTER TABLE items ADD COLUMN availability TEXT;`,
  // 10: "I bought this": the price paid, the day (in TIMEZONE), and the returns
  // window worked out then (JSON, aftersales.ts PurchaseWindow), so a later
  // policy change doesn't rewrite it. alerted_cents: the lowest price already
  // alerted as "down since you bought it".
  `CREATE TABLE purchases (
     id            INTEGER PRIMARY KEY,
     item_id       INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
     price_cents   INTEGER NOT NULL,
     bought_on     TEXT NOT NULL,
     window        TEXT NOT NULL,
     alerted_cents INTEGER,
     created_at    TEXT NOT NULL
   );
   CREATE INDEX purchases_item ON purchases(item_id, bought_on);`,
  // 11: the title is yours (typed or confirmed when adding, or edited since).
  // Checks keep the other titles current (a fixed reader renames "Home" to the
  // product's name) and never touch yours. Existing listings: yours, since the
  // add form let you change the title and nobody recorded whether you did.
  `ALTER TABLE items ADD COLUMN title_edited INTEGER NOT NULL DEFAULT 1;`,
  // 12: stock at your home store for this chain, from the last server check
  // (JSON: { id: the store it was read for, stock, note? }); null without one.
  // Not in price_history: online stock stays the stock that alerts and history use.
  `ALTER TABLE items ADD COLUMN store_stock TEXT;`,
  // 13: member prices. price_cents is your price: the member price where you're
  // in that store's program (members.ts), else the price everyone pays. Both
  // are kept, on the listing and each history row, so joining or leaving
  // recomputes everything; member_applied says which one price_cents is.
  `ALTER TABLE items ADD COLUMN public_price_cents INTEGER;
   ALTER TABLE items ADD COLUMN member_price_cents INTEGER;
   ALTER TABLE items ADD COLUMN member_applied INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE price_history ADD COLUMN public_price_cents INTEGER;
   ALTER TABLE price_history ADD COLUMN member_price_cents INTEGER;
   UPDATE items SET public_price_cents = price_cents;
   UPDATE price_history SET public_price_cents = price_cents;`,
];

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db: DB) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null };
  const current = row.v ?? 0;
  MIGRATIONS.forEach((sql, i) => {
    const version = i + 1;
    if (version <= current) return;
    db.exec('BEGIN');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(version, new Date().toISOString());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  });
}

/** Run fn in a transaction. */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export const nowIso = (d: Date = new Date()): string => d.toISOString();
