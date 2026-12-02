import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { Repo } from './repo.ts';
import { Scheduler } from './scheduler.ts';
import { buildApp, VERSION } from './api.ts';
import { BrowserPool } from './checker/browser.ts';
import { checkUrl } from './checker/check.ts';
import { locationSetter } from './checker/location.ts';

const cfg = loadConfig();
const db = openDb(cfg.DB_PATH);
const repo = new Repo(db);
const pool = new BrowserPool();
const location = locationSetter(cfg.POSTCODE);
const check = (url: string) => checkUrl(pool, url, { navTimeoutMs: cfg.NAV_TIMEOUT_SECONDS * 1000, location });

let scheduler: Scheduler | undefined;
const app = buildApp({ cfg, repo, scheduler: () => scheduler!, logger: { level: cfg.LOG_LEVEL } });
scheduler = new Scheduler(repo, cfg, check, app.log);

await app.listen({ port: cfg.PORT, host: cfg.HOST });
app.log.info({ version: VERSION, items: repo.items().length, scheduler: cfg.SCHEDULER, postcode: cfg.POSTCODE ? 'set (unused)' : 'not set' }, 'pricewatch started');
if (cfg.POSTCODE) app.log.warn('POSTCODE is set but not used yet: stores use the location they detect from this server\'s IP');
if (cfg.SCHEDULER === 'on') scheduler.start();

let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    app.log.info({ sig }, 'shutting down');
    await scheduler!.stop();
    await app.close();
    await pool.close();
    db.close();
    process.exit(0);
  });
}
